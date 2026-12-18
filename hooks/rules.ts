import type { Gap, Question } from '../types'

// ---------- Step 1: what always passes ----------

export type PreCheck =
  | { kind: 'skip'; reason: 'slash' | 'short' | 'empty' }
  | { kind: 'bang'; text: string }
  | { kind: 'check' }

export function preCheck(text: string): PreCheck {
  const t = text.trim()
  if (t === '') return { kind: 'skip', reason: 'empty' }
  if (t.startsWith('/')) return { kind: 'skip', reason: 'slash' }
  // `~` skips the check once. (`!` too, where it reaches the mod: the terminal's
  // prompt box takes a leading `!` as a shell command before any mod sees it.)
  // `~/path` is a home path, not a skip.
  if ((t.startsWith('~') && !t.startsWith('~/')) || t.startsWith('!')) {
    return { kind: 'bang', text: t.slice(1).trim() }
  }
  if (words(t) < 3) return { kind: 'skip', reason: 'short' }
  return { kind: 'check' }
}

export function words(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length
}

// ---------- Step 2: quick local rules ----------

const FILE_RE =
  /(?:^|[\s"'`(])(?:[\w~.-]+\/)*[\w-]+\.(?:[a-z][a-z0-9]{0,5})\b(?![\w-])/i
const PATH_RE = /(?:^|\s)(?:\.{0,2}\/|~\/)[\w./-]+/
const DONE_RE =
  /\b(done (?:when|if|means)|finished when|until|so that|make sure|ensure|verify|confirm|check (?:that|it)|tests? pass|passes|should (?:still )?(?:pass|work|render|show|return|print|look)|must|keep (?:it )?(?:under|below|within|above|at)|under \d|at most|no more than|at least|renders?\b|without breaking|expected|success(?:ful)? when)\b/i
const VAGUE_RE =
  /\b(better|improve|fix|clean ?up|nicer|optimi[sz]e|refactor|tidy|polish|tweak|look (?:at|into)|sort out|update|redo|rework|help with|do something)\b/i
const SPECIFIC_RE =
  /\d|%|"[^"]+"|'[^']{2,}'|`[^`]+`|\b(bigger|smaller|larger|rename|add|remove|delete|replace|convert|move|translate|split|merge|bold|italic|centre|center|red|blue|green)\b/i
const EFFORT_RE =
  /\b(quick(?:ly)?|fast|rough(?:ly)?|thorough(?:ly)?|careful(?:ly)?|in depth|deep|detailed|brief(?:ly)?|minimal|small change|light touch|full rewrite)\b/i

export type Signals = {
  words: number
  hasFile: boolean
  hasDone: boolean
  goalMissing: boolean
  effortMissing: boolean
}

export function signals(text: string): Signals {
  const n = words(text)
  const vague = VAGUE_RE.test(text)
  const specific = SPECIFIC_RE.test(text)
  return {
    words: n,
    hasFile: FILE_RE.test(text) || PATH_RE.test(text),
    hasDone: DONE_RE.test(text),
    goalMissing: (vague && !specific) || (n <= 4 && !specific),
    effortMissing: !EFFORT_RE.test(text),
  }
}

export type Verdict =
  | { kind: 'pass' }
  | { kind: 'vague'; gaps: Gap[] }
  | { kind: 'unsure'; gaps: Gap[] }

/** Rules only. `vague` holds for sure, `unsure` lets the model decide. */
export function judge(s: Signals): Verdict {
  const gaps: Gap[] = []
  if (s.goalMissing) gaps.push('goal')
  if (!s.hasDone) gaps.push('done')
  if (!s.hasFile) gaps.push('context')

  // Clear enough: a real goal, a way to tell it's done, and something to anchor it.
  if (!s.goalMissing && s.hasDone && (s.hasFile || s.words >= 12)) {
    return { kind: 'pass' }
  }
  // Short and missing the goal or the finish line: hold.
  if ((s.goalMissing || !s.hasDone) && s.words <= 10) {
    return { kind: 'vague', gaps }
  }
  return { kind: 'unsure', gaps }
}

// ---------- Context: can the project answer "which file?" ----------

const STOP = new Set(
  'the a an and or but to of in on at for with from into this that these those it its my our your make fix change update better improve please can could would should just some more less file files script code thing stuff look help do does did be is are was were have has had'.split(
    ' ',
  ),
)

/** Words in the prompt worth matching against file names. */
export function keywords(text: string): string[] {
  return [
    ...new Set(
      text
        .toLowerCase()
        .split(/[^a-z0-9_.-]+/)
        .map(w => w.replace(/^[.-]+|[.-]+$/g, ''))
        .filter(w => w.length >= 3 && !STOP.has(w)),
    ),
  ]
}

/** Project files a prompt might mean: by extension (`srt`) or name part (`thumbnail`). */
export function candidates(text: string, files: readonly string[]): string[] {
  const keys = keywords(text)
  if (keys.length === 0) return []
  const hits = files.filter(path => {
    const name = path.split('/').pop()!.toLowerCase()
    const ext = name.includes('.') ? name.split('.').pop()! : ''
    return keys.some(k => k === ext || (k.length >= 4 && name.includes(k)))
  })
  return hits.slice(0, 20)
}

// ---------- Step 3: the model ----------

export const SYSTEM = `You are Ask First, a prompt checker inside Claude Code. A developer typed a prompt for a coding assistant. Decide whether it is missing something important, and if so write short questions.

The four gaps:
- goal: what they actually want (what "better" or "fix" means here)
- done: how the assistant knows it is finished, or how to check
- context: which file, project or audience; ONLY when it can't be worked out from the project files listed
- effort: a quick pass or thorough; never a reason to hold on its own

Rules:
- If the assistant's last message is given and the prompt is a REPLY to it (an answer to its question, a choice, feedback, a report of what happened, "that worked", "try again") rather than a new task, set hold=false. The conversation already gives it context.
- The assistant's last message can also fill gaps: "do that" after a clear plan is not vague.
- At most 3 questions, most important gap first.
- Each question: under 12 words, plain English, about THIS prompt.
- Each question gets 2 or 3 short answer options (1-4 words each) that a developer would likely pick.
- Never ask about effort alone; only add it as a last question when other gaps exist.
- "rewrite": in rewrite mode only, the prompt rewritten to fill the gaps with sensible assumptions, in the developer's voice, at most 3x the original length; keep their words. It is sent as written, so it must be complete: no "…", no placeholders, no unfinished sentence. Only assume what the prompt, project files or last message support; where a guess would be risky, leave that part in their words. When a word could mean very different things (package, deploy, release, upload), keep their word instead of picking a meaning, and never add publishing, deploying, uploading, deleting or sending that the prompt doesn't name. In ask mode, "rewrite" is "".
- If "Answers so far" are given, the developer already answered those questions: ask only about the remaining gaps, build on those answers and never contradict them.
- Be fast: no explanation, JSON only.
Reply with JSON only: {"hold": boolean, "gaps": [...], "questions": [{"gap","question","options":[...]}], "rewrite": string}`

export const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['hold', 'gaps', 'questions', 'rewrite'],
  properties: {
    hold: { type: 'boolean' },
    gaps: {
      type: 'array',
      items: { type: 'string', enum: ['goal', 'done', 'context', 'effort'] },
    },
    questions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['gap', 'question', 'options'],
        properties: {
          gap: { type: 'string', enum: ['goal', 'done', 'context', 'effort'] },
          question: { type: 'string' },
          options: { type: 'array', items: { type: 'string' } },
        },
      },
    },
    rewrite: { type: 'string' },
  },
} as const

export function modelPrompt(
  text: string,
  mode: 'ask' | 'rewrite',
  ruleGaps: Gap[],
  files: string[],
  lastReply = '',
  answered: string[] = [],
): string {
  const ctx =
    files.length === 0
      ? 'No project files match the prompt.'
      : files.length === 1
        ? `Exactly one project file matches, so do NOT ask about context: ${files[0]}`
        : `Several project files match, so context is a gap: ${files.slice(0, 8).join(', ')}`
  return [
    `Prompt: ${JSON.stringify(text)}`,
    `Mode: ${mode}`,
    `Gaps the quick rules saw: ${ruleGaps.join(', ') || 'none'}`,
    ctx,
    lastReply
      ? `Assistant's last message (end of it): ${JSON.stringify(lastReply)}`
      : 'No earlier messages: this starts the conversation.',
    ...(answered.length ? [`Answers so far:\n${answered.join('\n')}`] : []),
  ].join('\n')
}

const ORDER: Gap[] = ['goal', 'done', 'context', 'effort']
const GAPS = new Set<string>(ORDER)

export type ModelAnswer = {
  hold: boolean
  gaps: Gap[]
  questions: Question[]
  rewrite: string
}

/** Parse and tidy what the model said; `null` when it isn't usable. */
export function parseAnswer(raw: string): ModelAnswer | null {
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  let j: any
  try {
    j = JSON.parse(raw.slice(start, end + 1))
  } catch {
    return null
  }
  if (typeof j !== 'object' || j === null) return null
  const questions: Question[] = (Array.isArray(j.questions) ? j.questions : [])
    .filter((q: any) => q && GAPS.has(q.gap) && typeof q.question === 'string')
    .map((q: any) => ({
      gap: q.gap as Gap,
      question: String(q.question).trim().slice(0, 140),
      options: (Array.isArray(q.options) ? q.options : [])
        .map((o: any) => String(o).trim().slice(0, 40))
        .filter(Boolean)
        .slice(0, 3),
    }))
  return {
    hold: j.hold === true,
    gaps: (Array.isArray(j.gaps) ? j.gaps : []).filter((g: any) => GAPS.has(g)),
    questions,
    rewrite: typeof j.rewrite === 'string' ? j.rewrite.trim() : '',
  }
}

/**
 * Combine rules, project files and the model into the final decision.
 * Returns the questions to ask (empty = send unchanged).
 */
export function decide(
  verdict: Verdict,
  answer: ModelAnswer,
  files: string[],
  hasHistory = false,
): { gaps: Gap[]; questions: Question[] } {
  // Mid-conversation, the model (which sees Claude's last message) decides;
  // at the start, the rules' "vague" holds for sure.
  const hold = answer.hold || (verdict.kind === 'vague' && !hasHistory)
  if (!hold) return { gaps: [], questions: [] }

  let qs = answer.questions.slice()
  // Context: the project decides, not the model.
  if (files.length === 1) qs = qs.filter(q => q.gap !== 'context')
  if (files.length >= 2) {
    const names = files.slice(0, 3).map(f => f.split('/').pop()!)
    const existing = qs.find(q => q.gap === 'context')
    const q: Question = {
      gap: 'context',
      question: existing?.question ?? 'Which file do you mean?',
      options: names,
    }
    qs = [...qs.filter(x => x.gap !== 'context'), q]
  }
  // One question per gap, most important first, never more than 3.
  const seen = new Set<Gap>()
  qs = qs
    .sort((a, b) => ORDER.indexOf(a.gap) - ORDER.indexOf(b.gap))
    .filter(q => (seen.has(q.gap) ? false : (seen.add(q.gap), true)))
  // Effort never holds on its own.
  if (qs.every(q => q.gap === 'effort')) return { gaps: [], questions: [] }
  qs = qs.slice(0, 3)
  return { gaps: qs.map(q => q.gap), questions: qs }
}

/**
 * Keep a rewrite short, but never cut one mid-sentence: the card text is what gets
 * sent, and a rewrite ending in "…" reached Claude as a broken prompt (video 19 test).
 * A long rewrite is cut at its last full sentence; with no sentence to cut at, it
 * stays whole. A trailing "…" from the model itself is dropped.
 */
export function capRewrite(original: string, rewrite: string): string {
  const text = rewrite.trim().replace(/\s*(…|\.\.\.)$/, '')
  const max = Math.max(original.length * 3, 400)
  if (text.length <= max) return text
  const cut = text.slice(0, max)
  const stop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('.\n'), cut.lastIndexOf('? '), cut.lastIndexOf('! '))
  return stop > max / 2 ? cut.slice(0, stop + 1) : text
}

/**
 * Swap the questions still to come for ones written after the earlier answers.
 * Questions already answered never change; a gap the model no longer asks about
 * keeps its first question.
 */
export function adaptQuestions(questions: Question[], from: number, fresh: Question[]): Question[] {
  const done = new Set(questions.slice(0, from).map(q => q.gap))
  return questions.map((q, i) => {
    if (i < from) return q
    const better = fresh.find(f => f.gap === q.gap && !done.has(f.gap) && f.question.trim() !== '')
    return better ? { ...better, options: better.options.length ? better.options : q.options } : q
  })
}

// ---------- Step 4: sending with answers ----------

export const LABEL: Record<Gap, string> = {
  goal: 'Goal',
  done: 'Done looks like',
  context: 'Context',
  effort: 'Effort',
}

export function withAnswers(
  original: string,
  questions: Question[],
  answers: (string | null)[],
): string {
  const lines = questions
    .map((q, i) => [q, answers[i]] as const)
    .filter(([, a]) => a !== null && a !== undefined && a.trim() !== '')
    .map(([q, a]) => `- ${LABEL[q.gap]}: ${a!.trim()}`)
  if (lines.length === 0) return original
  return `${original}\n\nAsk First answers:\n${lines.join('\n')}`
}

// ---------- Recap ----------

export type Outcome =
  | 'passed'
  | 'failed'
  | 'answered'
  | 'skipped'
  | 'rewrite'
  | 'edited'
  | 'mine'

export type LogEntry = {
  t: string
  mode: 'ask' | 'rewrite'
  gaps: Gap[]
  outcome: Outcome
  /** Why a check failed, and how long the model took (ms). */
  why?: string
  ms?: number
  prompt?: string
}

const SENTENCE: Record<Gap, string> = {
  goal: 'what you actually want',
  done: 'what done looks like',
  context: 'which file or project you mean',
  effort: 'how much effort you want',
}

export type Recap = {
  checked: number
  held: number
  ranked: { gap: Gap; pct: number }[]
  top: string | null
  outcomes: Partial<Record<Outcome, number>>
}

export function recap(entries: LogEntry[], now: number): Recap {
  const since = now - 7 * 24 * 3600 * 1000
  const week = entries.filter(e => Date.parse(e.t) >= since)
  const held = week.filter(e => e.outcome !== 'passed' && e.outcome !== 'failed')
  const outcomes: Partial<Record<Outcome, number>> = {}
  for (const e of week) outcomes[e.outcome] = (outcomes[e.outcome] ?? 0) + 1
  const ranked = ORDER.map(gap => ({
    gap,
    pct:
      held.length === 0
        ? 0
        : Math.round((100 * held.filter(e => e.gaps.includes(gap)).length) / held.length),
  }))
    .filter(r => r.pct > 0)
    .sort((a, b) => b.pct - a.pct || ORDER.indexOf(a.gap) - ORDER.indexOf(b.gap))
  let top: string | null = null
  const first = ranked[0]
  if (first) {
    const { gap, pct } = first
    const how = pct >= 70 ? 'almost never say' : pct >= 40 ? 'often leave out' : 'sometimes leave out'
    top = `You ${how} ${SENTENCE[gap]}.`
  }
  return { checked: week.length, held: held.length, ranked, top, outcomes }
}

export function recapText(r: Recap): string {
  if (r.checked === 0) {
    return '## Ask First · last 7 days\n\nNo prompts checked yet.'
  }
  const bar = (pct: number) => {
    const n = Math.round(pct / 5)
    return '█'.repeat(n) + '░'.repeat(20 - n)
  }
  const heldPct = Math.round((100 * r.held) / r.checked)
  const rows = r.ranked.map(
    ({ gap, pct }) => `${LABEL[gap].padEnd(16)} ${bar(pct)} ${String(pct).padStart(3)}%`,
  )
  const o = r.outcomes
  const parts = [
    `## Ask First · last 7 days`,
    ``,
    `**${r.checked}** prompts checked · **${r.held}** held (${heldPct}%)`,
  ]
  if (rows.length > 0) {
    parts.push('', 'Missing from held prompts:', '', '```', ...rows, '```')
  }
  if (r.top) parts.push('', `> **${r.top}**`)
  const tally = [
    o.answered && `${o.answered} answered`,
    o.skipped && `${o.skipped} skipped`,
    o.rewrite && `${o.rewrite} rewrites sent`,
    o.edited && `${o.edited} rewrites edited`,
    o.mine && `${o.mine} sent as typed`,
    o.failed && `${o.failed} check failed`,
  ].filter(Boolean)
  if (tally.length > 0) parts.push('', tally.join(' · '))
  return parts.join('\n')
}
