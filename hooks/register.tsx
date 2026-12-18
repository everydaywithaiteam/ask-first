import { atom, read, update } from 'claude-code'
import type { EngineInterface, ModelCompleteRequest, ModelCompleteResult, Register } from 'claude-code'

import type { Held } from '../types'
import {
  LABEL,
  SCHEMA,
  adaptQuestions,
  SYSTEM,
  capRewrite,
  candidates,
  decide,
  judge,
  modelPrompt,
  parseAnswer,
  preCheck,
  recap,
  recapText,
  signals,
  withAnswers,
} from './rules'
import type { LogEntry, Outcome } from './rules'

type $ = EngineInterface
type Mode = 'ask' | 'rewrite' | 'off'

// Change the shape tag when Held's fields change: it ignores what an older version stored.
const held = atom({ plugin: 'ask-first', key: 'held' } as const, null, { shape: 'held-2' })
const passOnce = atom({ plugin: 'ask-first', key: 'passOnce' } as const, false)

const LOG_NAME = 'askfirst-log.jsonl'
const MODES: readonly Mode[] = ['ask', 'rewrite', 'off']

// Prompts that come from somewhere other than the person typing them.
const NOT_TYPED = new Set([
  'plugin',
  'task-notification',
  'scheduled-trigger',
  'peer',
  'peer-send-message',
  'projects-relay',
  'channel',
  'coordinator',
  'observer',
  'observer-activity',
  'auto-continuation',
  'slack-ping',
])

// Settings and per-load values. Module variables start over on a reload, which is fine here.
const cfg = { model: 'claude-haiku-5-5', limit: 6000, storePrompts: false, cwd: '', interactive: true }
let dataDir = ''
// When the model was last called (ms). A warm-up while typing keeps the connection
// ready for Enter; a cold one made checks miss the old 3-second limit (break 10).
let lastModelAt = 0
let modeCache: Mode = 'ask'
const WARM_AFTER_MS = 20_000
let fileCache: { at: number; files: string[] } | null = null

// ---------- helpers ----------

async function getMode($: $): Promise<Mode> {
  const m = await $.store.get('mode')
  modeCache = MODES.includes(m as Mode) ? (m as Mode) : 'ask'
  return modeCache
}

async function logPath($: $): Promise<string> {
  if (!dataDir) {
    try {
      dataDir = (await $.process.hookEnv()).CLAUDE_PLUGIN_DATA ?? ''
    } catch {
      dataDir = ''
    }
    if (!dataDir) dataDir = `${$.plugin.root}/.data`
  }
  return `${dataDir}/${LOG_NAME}`
}

async function readLog($: $): Promise<LogEntry[]> {
  const path = await logPath($)
  if (!(await $.fs.exists(path))) return []
  const text = await $.fs.read(path)
  return text
    .split('\n')
    .filter(Boolean)
    .flatMap(line => {
      try {
        return [JSON.parse(line) as LogEntry]
      } catch {
        return []
      }
    })
}

async function log($: $, entry: Omit<LogEntry, 't' | 'prompt'>, prompt: string) {
  try {
    const path = await logPath($)
    const line: LogEntry = { t: new Date(await $.clock.now()).toISOString(), ...entry }
    if (cfg.storePrompts) line.prompt = prompt
    const old = (await $.fs.exists(path)) ? await $.fs.read(path) : ''
    const lines = old.split('\n').filter(Boolean).slice(-4999)
    lines.push(JSON.stringify(line))
    await $.fs.write(path, lines.join('\n') + '\n')
  } catch (err) {
    $.ui.log(`Ask First couldn't write its log: ${String(err)}`, { to: 'debug' })
  }
}

/** Project files, a few levels deep, skipping the usual noise. Cached for 30s. */
async function projectFiles($: $): Promise<string[]> {
  const now = await $.clock.now()
  if (fileCache && now - fileCache.at < 30_000) return fileCache.files
  const out: string[] = []
  const SKIP = /^(\.|node_modules$|venv$|\.venv$|__pycache__$|dist$|build$|target$)/
  async function walk(dir: string, rel: string, depth: number) {
    if (depth > 3 || out.length > 3000) return
    let entries
    try {
      entries = await $.fs.list(dir)
    } catch {
      return
    }
    for (const ent of entries) {
      if (SKIP.test(ent.name)) continue
      const r = rel ? `${rel}/${ent.name}` : ent.name
      if (ent.kind === 'file') out.push(r)
      else if (ent.kind === 'dir') await walk(`${dir}/${ent.name}`, r, depth + 1)
    }
  }
  await walk(cfg.cwd || (await $.session.cwd()), '', 0)
  fileCache = { at: now, files: out }
  return out
}

/** The end of Claude's last reply, so the model can tell a reply from a new task. */
async function lastAssistant($: $): Promise<string> {
  try {
    const rows = await $.session.messages({ last: 6 })
    if ('deny' in rows) return ''
    const reply = [...rows].reverse().find(m => m.role === 'assistant' && m.text.trim() !== '')
    return reply ? reply.text.trim().slice(-250) : ''
  } catch {
    return ''
  }
}

/**
 * One check with a backup: if the model hasn't answered after HEDGE_MS, the same
 * request goes again and the first answer wins. Normal checks cost one call; only
 * the rare slow one costs two. Both end by `limit`, so a prompt never waits longer.
 */
const HEDGE_MS = 1800
async function askModel(
  $: $,
  req: Omit<ModelCompleteRequest, 'timeoutMs'>,
  limit: number,
): Promise<{ result: ModelCompleteResult; ms: number; hedged: boolean }> {
  const t0 = await $.clock.now()
  lastModelAt = Date.now()
  let done = false
  const first = $.model.complete({ ...req, timeoutMs: limit }).then(async result => {
    $.ui.log(`Ask First: first call ${result.isAnswered ? 'answered' : result.reason} at ${(await $.clock.now()) - t0}ms (limit ${limit})`, { to: 'debug' })
    done = true
    return { result, hedged: false }
  })
  const backup = $.clock.sleep(HEDGE_MS).then(async () => {
    const left = limit - ((await $.clock.now()) - t0)
    if (done || left < 600) return new Promise<never>(() => undefined)
    $.ui.log(`Ask First: backup call sent, ${left}ms left`, { to: 'debug' })
    const result = await $.model.complete({ ...req, timeoutMs: left })
    $.ui.log(`Ask First: backup call ${result.isAnswered ? 'answered' : result.reason} at ${(await $.clock.now()) - t0}ms`, { to: 'debug' })
    // A failed backup never beats the first call: let the first one decide.
    if (!result.isAnswered) return new Promise<never>(() => undefined)
    return { result, hedged: true }
  }).catch(() => new Promise<never>(() => undefined)) // the backup can never break the check
  const won = await Promise.race([first, backup])
  return { ...won, ms: (await $.clock.now()) - t0 }
}

/** Take the held prompt off hold; false if something else already did. */
async function claim($: $, job: Held): Promise<boolean> {
  let mine = false
  await update($, held, cur => {
    if (cur?.id !== job.id) return cur
    mine = true
    return null
  })
  return mine
}

/** Send the held prompt on, once. `text` is what goes to Claude. */
async function release($: $, job: Held, outcome: Outcome, text: string, why = '') {
  if (!(await claim($, job))) return // already sent by another press
  await log($, { mode: job.kind, gaps: job.gaps, outcome, ms: job.ms, ...(why ? { why } : {}) }, job.original)
  // The held text comes back into the box after the drop. Clear it, or the next
  // prompt is typed onto its end (break 11). Only when it's still exactly that text.
  try {
    const box = await $.prompt.read()
    if (box.text.trim() === job.original.trim()) await $.prompt.fill({ text: '' })
  } catch {
    // never block the send
  }
  // Not awaited: from inside prompt.submit the turn can't start until we return.
  void $.prompt
    .submit({ text, asUser: true, consent: 'Answered Ask First' })
    .catch(err => $.ui.toast(`Ask First couldn't send the prompt: ${String(err)}`))
}

async function answer($: $, job: Held, value: string | null) {
  const answers = job.answers.slice()
  answers[job.index] = value
  const next = job.index + 1
  if (next >= job.questions.length) {
    const all = answers.every(a => a === null)
    await release(
      $,
      { ...job, answers },
      all ? 'skipped' : 'answered',
      withAnswers(job.original, job.questions, answers),
    )
    return
  }
  await update($, held, cur => (cur?.id === job.id ? { ...cur, answers, index: next } : cur))
  adaptLater($, job, answers, next)
}

/**
 * After an answer, ask the model again for the questions still to come, so they
 * build on what was just said (video 19: "do the upload package" → "YouTube", and
 * the next question still asked about PyPI). Runs in the background within the
 * time limit; if it's slow, fails, or the person has moved on, nothing changes.
 */
async function adaptRest($: $, job: Held, answers: (string | null)[], from: number) {
  if (from >= job.questions.length) return
  const answered = job.questions
    .slice(0, from)
    .map((q, i) => [q, answers[i]] as const)
    .filter(([, a]) => a !== null && a !== undefined && a.trim() !== '')
    .map(([q, a]) => `- ${LABEL[q.gap]} (${q.question}): ${a!.trim()}`)
  if (answered.length === 0) return // only skips so far: nothing new to build on
  let files: string[] = []
  try {
    files = candidates(job.original, await projectFiles($))
  } catch {
    files = []
  }
  const { result } = await askModel(
    $,
    {
      model: cfg.model,
      system: SYSTEM,
      prompt: modelPrompt(job.original, 'ask', job.gaps, files, '', answered),
      schema: SCHEMA as unknown as Record<string, unknown>,
      effort: 'low',
      maxTokens: 300,
    },
    cfg.limit,
  )
  const parsed = result.isAnswered ? parseAnswer(result.text) : null
  if (!parsed || parsed.questions.length === 0) return
  await update($, held, cur => {
    if (cur?.id !== job.id || cur.index !== from) return cur // answered on, or sent
    return { ...cur, questions: adaptQuestions(cur.questions, from, parsed.questions) }
  })
}

/**
 * A typed answer comes back into the prompt box after the drop, so the next
 * answer would be typed onto its end (seen live in video 19). Clear it once the
 * drop has put it back, only while the box still holds exactly that answer.
 */
function clearBoxLater($: $, text: string) {
  try {
    $.clock.after(150, async () => {
      try {
        const box = await $.prompt.read()
        if (box.text.trim() === text.trim()) await $.prompt.fill({ text: '' })
      } catch {
        // leave the box alone
      }
    })
  } catch {
    // leave the box alone
  }
}

/** Start adaptRest off the current dispatch; it can never break the prompt. */
function adaptLater($: $, job: Held, answers: (string | null)[], from: number) {
  try {
    $.clock.after(0, () => {
      void adaptRest($, job, answers, from).catch(err =>
        $.ui.log(`Ask First: couldn't adapt the next question: ${String(err)}`, { to: 'debug' }),
      )
    })
  } catch {
    // keep the questions as they are
  }
}

async function skipAll($: $, job: Held, why: string) {
  await release($, job, job.kind === 'rewrite' ? 'mine' : 'skipped', job.original, why)
}

export const register: Register = (on, options) => {
  cfg.model = String(options.model || 'claude-haiku-5-5')
  cfg.limit = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 6000
  cfg.storePrompts = options.storePrompts === true

  // ---------- session + command ----------

  on('session.start', async ($, e, next) => {
    cfg.cwd = e.cwd
    // `claude -p` and SDK runs have nobody to answer a question: never hold there.
    cfg.interactive = e.isInteractive !== false
    await getMode($)
    await $.command.register({
      name: 'askfirst',
      description: 'Ask First: switch mode (ask, rewrite, off) or show the recap',
      argumentHint: 'ask | rewrite | off | recap',
    })
    return next(e)
  })

  on('command.run', { command: 'askfirst' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    if (arg === 'recap') {
      const text = recapText(recap(await readLog($), await $.clock.now()))
      return { text, isTextDisplayOnly: true }
    }
    if (arg === 'speed') {
      // Hidden: times the real model call in this session.
      const times: string[] = []
      const lastText = await lastAssistant($)
      times.push(`last reply sent along: ${lastText.length} chars`)
      for (const sample of ['make the thumbnail script better', 'fix the srt', 'clean up the readme']) {
        const t0 = await $.clock.now()
        const r = await $.model.complete({
          model: cfg.model,
          system: SYSTEM,
          prompt: modelPrompt(sample, 'ask', ['goal', 'done'], [], lastText),
          schema: SCHEMA as unknown as Record<string, unknown>,
          effort: 'low', // Haiku 5.5 always thinks; low keeps it quick (break 11)
          maxTokens: 300,
          timeoutMs: 15_000,
        })
        const ms = (await $.clock.now()) - t0
        const tokens = r.usage ? `${r.usage.input_tokens} in / ${r.usage.output_tokens} out` : ''
        times.push(`- ${ms} ms · ${r.isAnswered ? 'answered' : r.reason} · ${tokens}${r.model ? ` · ${r.model}` : ''}${r.isAnswered ? ` · ${r.text.slice(0, 80)}` : ''}`)
      }
      return { text: `Ask First speed (${cfg.model}, limit ${cfg.limit} ms):\n${times.join('\n')}`, isTextDisplayOnly: true }
    }
    if (MODES.includes(arg as Mode)) {
      await $.store.set('mode', arg)
      modeCache = arg as Mode
      const what: Record<Mode, string> = {
        ask: 'vague prompts get up to 3 quick questions.',
        rewrite: 'vague prompts get a suggested rewrite to review.',
        off: 'every prompt goes straight through.',
      }
      return { text: `Ask First is now **${arg}**: ${what[arg as Mode]}`, isTextDisplayOnly: true }
    }
    const mode = await getMode($)
    return {
      text: `Ask First mode: **${mode}**\n\n\`/askfirst ask\` · \`/askfirst rewrite\` · \`/askfirst off\` · \`/askfirst recap\`\n\nStart a prompt with \`~\` to skip the check once.`,
      isTextDisplayOnly: true,
    }
  })

  // ---------- the check ----------

  on('prompt.submit', async ($, e, next) => {
    if (e.command || e.isMeta) return next(e)
    if (NOT_TYPED.has(e.origin.kind)) return next(e)
    if (e.turnId) return next(e) // typed while Claude is working: never hold
    if (!cfg.interactive) return next(e)

    // After "Edit", the next prompt goes through once.
    if (await read($, passOnce)) {
      await update($, passOnce, () => false)
      return next(e)
    }

    // A prompt is waiting: what's typed now answers it.
    const job = await read($, held)
    if (job) {
      let t = e.text.trim()
      // If the held prompt came back into the box, only what was added is the answer.
      if (t.startsWith(job.original) && t.length > job.original.length) {
        t = t.slice(job.original.length).trim()
      }

      if (job.kind === 'rewrite') {
        // 1 = send rewrite, 2 = edit, 3 = send mine; anything else = a new prompt of yours.
        if (!(await claim($, job))) return next(e)
        if (t === '1') {
          await log($, { mode: 'rewrite', gaps: job.gaps, outcome: 'rewrite', why: 'typed 1' }, job.original)
          return next({ ...e, text: job.rewrite })
        }
        if (t === '2') {
          await update($, passOnce, () => true)
          await log($, { mode: 'rewrite', gaps: job.gaps, outcome: 'edited', why: 'typed 2' }, job.original)
          void $.prompt.fill({ text: job.rewrite }).catch(() => undefined)
          return { drop: 'Ask First: the rewrite is in the prompt box. Edit it and press Enter.' }
        }
        await log($, { mode: 'rewrite', gaps: job.gaps, outcome: 'mine', why: t === '3' ? 'typed 3' : 'typed new prompt' }, job.original)
        return next(t === '3' ? { ...e, text: job.original } : e)
      }

      if (/^skip all$/i.test(t)) {
        if (!(await claim($, job))) return next(e)
        await log($, { mode: 'ask', gaps: job.gaps, outcome: 'skipped', why: 'typed skip all' }, job.original)
        return next({ ...e, text: job.original })
      }
      const q = job.questions[job.index]
      const picked = /^[1-9]$/.test(t) ? q?.options[Number(t) - 1] : undefined
      const value: string | null = picked ?? (/^(s|skip)$/i.test(t) ? null : t)
      const answers = job.answers.slice()
      answers[job.index] = value
      if (job.index + 1 >= job.questions.length) {
        // Last answer: this very submission becomes the prompt, answers added.
        if (!(await claim($, job))) return next(e)
        const all = answers.every(x => x === null)
        await log($, { mode: 'ask', gaps: job.gaps, outcome: all ? 'skipped' : 'answered', why: 'typed' }, job.original)
        return next({ ...e, text: withAnswers(job.original, job.questions, answers) })
      }
      await update($, held, cur =>
        cur?.id === job.id ? { ...cur, answers, index: job.index + 1 } : cur,
      )
      adaptLater($, job, answers, job.index + 1)
      clearBoxLater($, e.text)
      return {
        drop: `Ask First: got it${value === null ? ' (skipped)' : `: ${value}`}. Question ${job.index + 2} of ${job.questions.length} is above the prompt box.`,
      }
    }

    const pre = preCheck(e.text)
    if (pre.kind === 'skip') return next(e)
    if (pre.kind === 'bang') return next({ ...e, text: pre.text })

    const mode = await getMode($)
    if (mode === 'off') return next(e)

    // Quick local rules first.
    const started = await $.clock.now()
    const verdict = judge(signals(e.text))
    if (verdict.kind === 'pass') {
      await log($, { mode, gaps: [], outcome: 'passed' }, e.text)
      return next(e)
    }

    // The rules can't clear it: ask the model, inside the time limit.
    let files: string[] = []
    try {
      files = candidates(e.text, await projectFiles($))
    } catch {
      files = []
    }
    const lastText = await lastAssistant($)
    const left = Math.max(300, cfg.limit - ((await $.clock.now()) - started))
    const { result, ms: modelMs, hedged } = await askModel(
      $,
      {
        model: cfg.model,
        system: SYSTEM,
        prompt: modelPrompt(e.text, mode, verdict.gaps, files, lastText),
        schema: SCHEMA as unknown as Record<string, unknown>,
        effort: 'low', // Haiku 5.5 always thinks; low keeps it quick (break 11)
        maxTokens: mode === 'rewrite' ? 450 : 300,
      },
      left,
    )
    $.ui.log(`Ask First: model ${result.isAnswered ? 'answered' : result.reason} in ${modelMs}ms${hedged ? ' (backup call won)' : ''}`, { to: 'debug' })
    const parsed = result.isAnswered ? parseAnswer(result.text) : null
    if (!parsed) {
      const why = result.isAnswered
        ? 'its answer was unreadable'
        : result.reason === 'aborted'
          ? `it took longer than ${Math.round(cfg.limit / 100) / 10}s`
          : result.reason === 'api-error'
            ? `the model call failed (${result.status ?? 'error'})`
            : 'the model gave no answer'
      $.ui.toast(`Ask First skipped the check: ${why}. Your prompt was sent as typed.`)
      const detail = result.isAnswered
        ? `unreadable: ${result.text.slice(0, 200)}`
        : `${result.reason}${result.reason === 'api-error' ? ` ${result.status} ${result.error}` : ''}`
      await log($, { mode, gaps: verdict.gaps, outcome: 'failed', why: detail, ms: modelMs }, e.text)
      return next(e)
    }

    const { gaps, questions } = decide(verdict, parsed, files, lastText !== '')
    if (questions.length === 0) {
      await log($, { mode, gaps: [], outcome: 'passed', ms: modelMs }, e.text)
      return next(e)
    }
    const rewrite = mode === 'rewrite' ? capRewrite(e.text, parsed.rewrite) : ''
    // When the model won't guess (an empty rewrite, or one that only repeats the
    // prompt), a rewrite card has nothing to offer: ask its questions instead.
    const same = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
    const kind: 'ask' | 'rewrite' =
      mode === 'rewrite' && rewrite !== '' && same(rewrite) !== same(e.text) ? 'rewrite' : 'ask'
    if (mode === 'rewrite' && kind === 'ask') {
      $.ui.log('Ask First: the rewrite added nothing, asking instead', { to: 'debug' })
    }

    const id = `${started}-${Math.random().toString(36).slice(2, 8)}`
    await update($, held, () => ({
      id,
      kind,
      original: e.text,
      gaps,
      questions,
      answers: questions.map(() => null),
      index: 0,
      rewrite,
      ms: modelMs,
    }))
    return {
      drop:
        kind === 'rewrite'
          ? 'Ask First is holding this prompt. Type 1 to send the rewrite above, 2 to edit it, 3 to send yours.'
          : mode === 'rewrite'
            ? "Ask First couldn't rewrite this safely, so it's asking instead. Answer the question above: type 1-3 or your own words, then Enter."
            : 'Ask First is holding this prompt. Answer the question above: type 1-3 or your own words, then Enter.',
    }
  }).catch(($, e, next) => next(e)) // never lose a prompt

  // ---------- warm-up while typing ----------

  on('prompt.edit', ($, e, next) => {
    const now = Date.now()
    if (modeCache !== 'off' && now - lastModelAt > WARM_AFTER_MS) {
      lastModelAt = now
      // From a timer, so the call isn't tied to this keystroke's dispatch.
      $.clock.after(0, () => {
        void $.model
          .complete({ model: cfg.model, prompt: 'Reply with: ok', effort: 'low', maxTokens: 1, timeoutMs: 10_000 })
          .catch(() => undefined)
      })
    }
    return next(e)
  })

  // ---------- Escape (terminal only: ui.key is a terminal event) ----------

  on('ui.key', { component: 'Prompt', key: 'escape' }, async ($, e, next) => {
    const job = await read($, held)
    if (!job) return next(e)
    await skipAll($, job, 'esc at prompt')
    return {}
  })
  on('ui.key', { component: 'AbovePrompt', key: 'escape' }, async ($, e, next) => {
    const job = await read($, held)
    if (!job) return next(e)
    await skipAll($, job, 'esc in band')
    return next(e) // let Esc also return focus to the prompt
  })

  // ---------- the band ----------

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const job = await read($, held)
    if (!job) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)

    if (job.kind === 'rewrite') {
      return (
        <Box flexDirection="column" borderStyle="round" borderColor="cyan" paddingX={1}>
          <Text bold color="cyan">
            Ask First · suggested rewrite
          </Text>
          <Text>{job.rewrite}</Text>
          <Text dimColor>Type 1, 2 or 3 in the prompt box and press Enter · Esc sends yours</Text>
          <Box flexDirection="row" gap={1} marginTop={1}>
            <Button
              key="af-send-rewrite"
              label="1. Send rewrite"
              hotkey="1"
              variant="primary"
              onPress={() => release($, job, 'rewrite', job.rewrite)}
            />
            <Button
              key="af-edit"
              label="2. Edit"
              hotkey="2"
              onPress={async () => {
                await update($, held, cur => (cur?.id === job.id ? null : cur))
                await update($, passOnce, () => true)
                await log($, { mode: 'rewrite', gaps: job.gaps, outcome: 'edited' }, job.original)
                await $.prompt.fill({ text: job.rewrite })
              }}
            />
            <Button
              key="af-send-mine"
              label="3. Send mine"
              hotkey="3"
              onPress={() => release($, job, 'mine', job.original)}
            />
          </Box>
        </Box>
      )
    }

    const q = job.questions[job.index]
    if (!q) return next(e)
    return (
      <Box flexDirection="column" borderStyle="round" borderColor="cyan" paddingX={1}>
        <Text bold color="cyan">
          Ask First · question {job.index + 1} of {job.questions.length}
        </Text>
        <Text bold>{q.question}</Text>
        <Box flexDirection="row" gap={1} flexWrap="wrap">
          {q.options.map((opt, i) => (
            <Button
              key={`af-opt-${job.index}-${i}`}
              label={`${i + 1}. ${opt}`}
              hotkey={String(i + 1) as '1'}
              onPress={() => answer($, job, opt)}
            />
          ))}
          <Button key={`af-skip-${job.index}`} label="s. Skip" hotkey="s" onPress={() => answer($, job, null)} />
          <Button key="af-skip-all" label="Skip all" hotkey="a" onPress={() => skipAll($, job, 'skip all button')} />
        </Box>
        <Text dimColor>
          Type 1-{q.options.length} or your own answer in the prompt box, then Enter · s skips · Esc sends as typed
        </Text>
      </Box>
    )
  })
}
