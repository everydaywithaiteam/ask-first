import { expect, test } from 'claude-code/testing'

import { candidates, judge, preCheck, recap, signals, withAnswers } from './hooks/rules'

const SURFACES = ['terminal', 'desktop'] as const

const BAND = {
  plugin: 'ask-first',
  component: 'AbovePrompt',
  requestId: 'band',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 20,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 19 },
    view: {},
  },
} as const

const MODEL_REPLY = JSON.stringify({
  hold: true,
  gaps: ['goal', 'done', 'effort'],
  questions: [
    { gap: 'goal', question: 'What should "better" mean?', options: ['Faster', 'Cleaner code', 'Better titles'] },
    { gap: 'done', question: 'How will you know it worked?', options: ['Tests pass', 'Looks right'] },
    { gap: 'effort', question: 'Quick pass or thorough?', options: ['Quick', 'Thorough'] },
  ],
  rewrite: 'Make the thumbnail script produce cleaner titles; done when the test image renders.',
})

/** Stand in for the engine: record what reaches the session, stub the model. */
function engine(on: any, reply: any = { isAnswered: true, text: MODEL_REPLY }, history: any[] = []) {
  const sent: string[] = []
  const toasts: string[] = []
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'askfirst' } }))
  on('prompt.submit', (_: any, e: any) => {
    sent.push(e.text)
    return { text: e.text }
  })
  on('model.complete', () => ({
    value: { usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }, model: 'claude-haiku-5-5', ...reply },
  }))
  on('ui.toast', (_: any, e: any) => {
    toasts.push(String(e.text))
    return { value: undefined }
  })
  on('clock.now', () => ({ value: Date.parse('2026-12-16T12:00:00Z') }))
  const store: Record<string, unknown> = {}
  on('store.get', (_: any, e: any) => ({ value: store[e.key] }))
  on('store.set', (_: any, e: any) => {
    store[e.key] = e.value
    return { value: undefined }
  })
  on('ui.log', () => ({ value: undefined }))
  on('clock.sleep', () => ({ value: undefined }))
  on('session.messages', () => ({ value: history }))
  on('fs.list', () => ({ value: [] }))
  on('fs.exists', () => ({ value: false }))
  on('fs.write', () => ({ value: undefined }))
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_DATA: '/tmp/askfirst-test' } }))
  return { sent, toasts }
}

async function type($: any, text: string) {
  return $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false })
}

// ---------- rules ----------

test('rules: what always passes', async () => {
  expect(preCheck('yes')).toEqual({ kind: 'skip', reason: 'short' })
  expect(preCheck('go on')).toEqual({ kind: 'skip', reason: 'short' })
  expect(preCheck('/askfirst recap')).toEqual({ kind: 'skip', reason: 'slash' })
  expect(preCheck('!fix the srt')).toEqual({ kind: 'bang', text: 'fix the srt' })
  expect(preCheck('~fix the srt')).toEqual({ kind: 'bang', text: 'fix the srt' })
  expect(preCheck('~/notes.md is out of date')).toEqual({ kind: 'check' })
})

test('rules: vague vs clear (tests 1, 2, 3)', async () => {
  expect(judge(signals('make the thumbnail script better')).kind).toBe('vague')
  expect(judge(signals('fix the srt')).kind).toBe('vague')
  expect(
    judge(
      signals(
        'In thumbnail.py, make the headline font 20% bigger and keep it under 1280px wide. Done when the test image renders.',
      ),
    ).kind,
  ).toBe('pass')
})

test('rules: context comes from the project files', async () => {
  const files = ['a/ep1.srt', 'b/ep2.srt', 'thumbnail.py', 'README.md']
  expect(candidates('fix the srt', files)).toEqual(['a/ep1.srt', 'b/ep2.srt'])
  expect(candidates('fix the srt', ['only.srt'])).toEqual(['only.srt'])
  expect(candidates('make the thumbnail script better', files)).toEqual(['thumbnail.py'])
})

test('rules: answers are added as a labeled block', async () => {
  const qs = [
    { gap: 'goal' as const, question: 'q1', options: [] },
    { gap: 'done' as const, question: 'q2', options: [] },
  ]
  expect(withAnswers('fix it', qs, ['Shorter lines', null])).toBe(
    'fix it\n\nAsk First answers:\n- Goal: Shorter lines',
  )
  expect(withAnswers('fix it', qs, [null, null])).toBe('fix it')
})

test('rules: recap ranks gaps and names the top one', async () => {
  const now = Date.parse('2026-12-16T12:00:00Z')
  const t = '2026-12-16T10:00:00Z'
  const r = recap(
    [
      { t, mode: 'ask', gaps: ['goal', 'done'], outcome: 'answered' },
      { t, mode: 'ask', gaps: ['done'], outcome: 'skipped' },
      { t, mode: 'ask', gaps: [], outcome: 'passed' },
      { t: '2026-11-01T00:00:00Z', mode: 'ask', gaps: ['goal'], outcome: 'answered' },
    ],
    now,
  )
  expect(r.checked).toBe(3)
  expect(r.held).toBe(2)
  expect(r.ranked).toEqual([
    { gap: 'done', pct: 100 },
    { gap: 'goal', pct: 50 },
  ])
  expect(r.top).toBe('You almost never say what done looks like.')
})

// ---------- the real hooks ----------

for (const surface of SURFACES) {
  test(`ask: held, answered with buttons, sent with answers (${surface})`, async ($, on) => {
    const { sent } = engine(on)
    await $.session.start({ cwd: '/proj', surface, isInteractive: true })

    const r = await type($, 'make the thumbnail script better')
    expect(r.drop).toContain('Ask First is holding')
    expect(sent).toEqual([])

    const ui = await $.ui.mount({ ...BAND, surface })
    expect((await ui.find({ type: 'Text', text: /question 1 of 3/ }))?.text).toBeTruthy()
    await ui.press({ key: 'af-opt-0-2' }) // Better titles
    expect((await ui.find({ type: 'Text', text: /question 2 of 3/ }))?.text).toBeTruthy()
    await ui.press({ key: 'af-opt-1-0' }) // Tests pass
    await ui.press({ key: 'af-skip-2' }) // skip effort
    expect(sent).toEqual([
      'make the thumbnail script better\n\nAsk First answers:\n- Goal: Better titles\n- Done looks like: Tests pass',
    ])
    await ui.unmount()
  })

  test(`ask: Skip all sends the original (${surface})`, async ($, on) => {
    const { sent } = engine(on)
    await $.session.start({ cwd: '/proj', surface, isInteractive: true })
    await type($, 'make the thumbnail script better')
    const ui = await $.ui.mount({ ...BAND, surface })
    await ui.press({ key: 'af-skip-all' })
    expect(sent).toEqual(['make the thumbnail script better'])
    await ui.unmount()
  })

  test(`rewrite: the three buttons (${surface})`, async ($, on) => {
    const { sent } = engine(on)
    on('prompt.fill', (_: any, e: any) => {
      sent.push(`FILL:${e.text}`)
      return { isFilled: true, text: e.text, cursor: e.text.length }
    })
    await $.session.start({ cwd: '/proj', surface, isInteractive: true })
    await $.command.run({ command: 'askfirst', args: 'rewrite', origin: { kind: 'composer' } } as any)

    for (const [key, expected] of [
      ['af-send-rewrite', 'Make the thumbnail script produce cleaner titles; done when the test image renders.'],
      ['af-send-mine', 'make the thumbnail script better'],
      ['af-edit', 'FILL:Make the thumbnail script produce cleaner titles; done when the test image renders.'],
    ] as const) {
      sent.length = 0
      const r = await type($, 'make the thumbnail script better')
      expect(r.drop).toContain('send the rewrite')
      const ui = await $.ui.mount({ ...BAND, surface })
      expect((await ui.find({ type: 'Text', text: /suggested rewrite/ }))?.text).toBeTruthy()
      await ui.press({ key })
      expect(sent).toEqual([expected])
      await ui.unmount()
    }
    // After Edit, the edited prompt goes straight through.
    sent.length = 0
    await type($, 'my edited version of the prompt')
    expect(sent).toEqual(['my edited version of the prompt'])
  })
}

test('ask: typing in the prompt box answers the current question', async ($, on) => {
  const { sent } = engine(on)
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await type($, 'make the thumbnail script better')
  expect((await type($, 'bigger, bolder headline')).drop).toContain('Question 2 of 3')
  expect((await type($, 'the preview looks right')).drop).toContain('Question 3 of 3')
  expect((await type($, 'quick')).drop).toBeUndefined()
  expect(sent).toEqual([
    'make the thumbnail script better\n\nAsk First answers:\n- Goal: bigger, bolder headline\n- Done looks like: the preview looks right\n- Effort: quick',
  ])
})

test('clear, short, ! and slash prompts pass (tests 3, 4, 5)', async ($, on) => {
  const { sent } = engine(on, { isAnswered: false, reason: 'aborted' })
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  const clear =
    'In thumbnail.py, make the headline font 20% bigger and keep it under 1280px wide. Done when the test image renders.'
  await type($, clear)
  await type($, '!fix the srt')
  await type($, '~fix the srt')
  await type($, 'yes')
  expect(sent).toEqual([clear, 'fix the srt', 'fix the srt', 'yes'])
})

test('off mode sends everything unchanged (test 9)', async ($, on) => {
  const { sent } = engine(on)
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'askfirst', args: 'off', origin: { kind: 'composer' } } as any)
  await type($, 'make the thumbnail script better')
  expect(sent).toEqual(['make the thumbnail script better'])
})

test('a failed model call sends the prompt unchanged with a notice (test 12)', async ($, on) => {
  const { sent, toasts } = engine(on, { isAnswered: false, reason: 'api-error', status: 404, error: 'not_found_error' })
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await type($, 'make the thumbnail script better')
  expect(sent).toEqual(['make the thumbnail script better'])
  expect(toasts.join(' ')).toContain('sent as typed')
})

test('ask: typed 1-3 picks an option, s skips', async ($, on) => {
  const { sent } = engine(on)
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await type($, 'make the thumbnail script better')
  expect((await type($, '3')).drop).toContain('Better titles')
  expect((await type($, 's')).drop).toContain('(skipped)')
  await type($, '1')
  expect(sent).toEqual([
    'make the thumbnail script better\n\nAsk First answers:\n- Goal: Better titles\n- Effort: Quick',
  ])
})

test('ask: typed "skip all" sends the original', async ($, on) => {
  const { sent } = engine(on)
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await type($, 'make the thumbnail script better')
  await type($, 'skip all')
  expect(sent).toEqual(['make the thumbnail script better'])
})

test('rewrite: typed 1 sends the rewrite, 3 sends mine', async ($, on) => {
  const { sent } = engine(on)
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'askfirst', args: 'rewrite', origin: { kind: 'composer' } } as any)
  await type($, 'make the thumbnail script better')
  await type($, '1')
  await type($, 'make the thumbnail script better')
  await type($, '3')
  expect(sent).toEqual([
    'Make the thumbnail script produce cleaner titles; done when the test image renders.',
    'make the thumbnail script better',
  ])
})

test('a reply to Claude mid-conversation is not held when the model says so', async ($, on) => {
  const reply = { isAnswered: true, text: JSON.stringify({ hold: false, gaps: [], questions: [], rewrite: '' }) }
  const history = [
    { role: 'user', text: 'make the thumbnail script better', toolUses: [] },
    { role: 'assistant', text: 'Did the questions show up? Tell me what you saw.', toolUses: [] },
  ]
  const { sent } = engine(on, reply, history)
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await type($, 'ok try the second one')
  await type($, 'i just typed the numbers and it advanced, no Esc')
  expect(sent).toEqual(['ok try the second one', 'i just typed the numbers and it advanced, no Esc'])
})

test('held text that comes back into the box is not part of the answer', async ($, on) => {
  const { sent } = engine(on)
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await type($, 'make the thumbnail script better')
  expect((await type($, 'make the thumbnail script better2')).drop).toContain('Cleaner code')
})
