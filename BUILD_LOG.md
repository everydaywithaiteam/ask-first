# Ask First: build log

## Report back

_Filled in when the build is done._

---

## Log

Each entry: what broke, why, and how it was fixed.

### Plan decisions (before any code)

- **Hold = drop + resend.** A `prompt.submit` hook has a 10-second budget of its own time and can't wait for a person, so the mod answers `{ drop }` with a short reason, keeps the text in session state, draws the questions in the band (`AbovePrompt`), and resends with `$.prompt.submit({ text, asUser: true, consent })` when you're done.
- **Escape is terminal-only.** `ui.key` is raised only in the terminal. In the Desktop app, use the **Skip all** button.
- **Effort never triggers a hold.** It's only asked as an extra question on a prompt that's already held, or test 3 would be held.
- **Test 12** simulates the failure with a model id that doesn't exist, since the call uses Claude Code's own login.

### Break 1: the validator refused the module (first thing that broke)
- **What broke:** `claude plugin validate` failed: `$ is passed to "readLog", which is not a function declared at the top of this file`.
- **Why:** the helpers (`readLog`, `log`, `release`...) were closures inside `register`. The validator traces every use of `$` and only follows functions declared at the top level of a file.
- **Fix:** moved every helper to the top level and put the settings in one module-level `cfg` object. Validation passed on the second try.

### Break 2: in tests, every hook failed with "no implementation for store.get"
- **What broke:** 11 of 16 tests failed.
- **Why:** under `claude plugin test` nothing stands beneath the mod: the test has to answer `store.get`, `clock.now` and so on itself.
- **Fix:** the test's fake engine answers the store and the clock. **Good news hidden in it:** every one of those failures still sent the prompt through, unchanged. The `.catch` on `prompt.submit` works: a crash never loses a prompt.
- Also: a `!fix the srt` failure sent the `!` along, because the mode was read before the `!` check. Moved the `!` check first.

### Break 3: the band drew nothing: "h is not a function"
- **What broke:** the questions band was skipped on both surfaces.
- **Why:** I'd named the held prompt `h`. JSX compiles to calls to a global `h`, so my variable hid it.
- **Fix:** renamed it to `job`.

### Break 4: the last typed answer never sent the prompt
- **What broke:** answering the final question by typing in the prompt box dropped that submission and called `$.prompt.submit` from inside the `prompt.submit` hook. The resend never arrived.
- **Fix (better design):** the last typed answer now *becomes* the prompt: `next({ ...e, text: original + answers })`. No second send and no extra "dropped" line in the transcript. Button answers still resend with `$.prompt.submit`, which works because a press isn't inside `prompt.submit`.

### Break 5: first live test, prompt went straight through
- **What broke:** live test 1 (`make the thumbnail script better`) wasn't held. It reached Claude as typed.
- **Why:** the log said `outcome: failed`. The rules flagged it correctly, but the Haiku call didn't finish in the 3-second limit, so the mod sent it unchanged as designed. Measured over 4 cold `claude -p --plugin-dir` runs: 1.4–1.8s, and one at 3.0s (aborted). Haiku was writing a rewrite even in Ask mode, with up to 600 output tokens.
- **Fix:** in Ask mode Haiku leaves the rewrite empty and says "JSON only". The output cap dropped to 300 tokens (450 in Rewrite mode). Six cold runs afterwards: 1.23–1.38s, all inside the limit. Failed checks now log *why* and how long they took.
- **Useful trick:** `claude -p --plugin-dir <mod> "<prompt>"` runs the mod headless. A held prompt prints `Prompt dropped by a hook: Ask First is holding this prompt…`, so I can test the check without you.

### Break 6: "I couldn't answer these questions. Wouldn't allow me to select an answer"
- **What broke:** live test 1 was held and the question box appeared, but you couldn't pick an answer. The log showed `outcome: skipped`: the only way out was Escape, which sends the prompt as typed.
- **Why:** in the terminal's normal (non-fullscreen) layout, the band above the prompt doesn't take mouse clicks, and its buttons and hotkeys only work once the band has focus (**ctrl+x tab**). Nothing said so. The prompt box kept the keyboard.
- **Fix:** you answer from the prompt box you're already typing in:
  - `1`/`2`/`3` + Enter picks that option (the buttons are now numbered to match); `s` skips the question; `skip all` sends the prompt as typed; anything else is your own answer.
  - On the rewrite card, `1` sends the rewrite, `2` puts it in the box to edit, `3` sends yours.
  - The band's hint line says this, and the text field mentions ctrl+x tab for the buttons.
  - This works the same on every surface, and the buttons still work where clicks do (the Desktop app, fullscreen terminal).
- **Also caught:** my edit briefly deleted the `!`/slash/short-prompt check (it sat between the two markers I replaced). The tests caught it (`!fix the srt` arrived with its `!`) and it's back. 18 tests pass.
- Logged skips now say how they happened (`esc at prompt`, `skip all button`, `typed`…).

### Break 7: `!fix the srt` ran as a shell command (spec issue)
- **What broke:** test 4. In the terminal, typing `!` first in the prompt box switches it to shell (bash) mode. `fix the srt` ran in bash (`fix: command not found`) and never reached Ask First.
- **Why:** shell mode is Claude Code's own, and it takes the line before any `prompt.submit` hook runs. No mod can claim a leading `!` in the terminal.
- **Fix:** the skip prefix is now `~` (`~fix the srt` is sent as `fix the srt`), your pick. `!` still works anywhere it reaches the mod. `~/path…` is treated as a home path, not a skip. 18 tests pass.

### Break 8: Ask First held my reply to Claude, and the reply became an answer
- **What broke:** after test 7 you replied "I just typed in the numbers… I didn't press any Esc". Ask First held that reply as a vague prompt. Your reply then came back as the **Goal** answer, with a stray `1` on the end.
- **Why (two things):**
  1. The check judged every prompt alone. A reply to Claude has no file or "done" words, so it looked vague.
  2. Once the band has focus (ctrl+x tab or a click), it **keeps** the keyboard. Digits then press its buttons at once (that's why "it automatically advanced"), and other typing goes into the band's own text field, which caught your text. The log confirmed every answer that day came through the band, none through the prompt box.
- **Fix:**
  - Haiku now also sees the end of Claude's last message, and is told that a reply, feedback or answer is not a new task. Mid-conversation, Haiku decides. The rules alone only force a hold on the very first prompt.
  - Removed the band's text field. Your own answers go in the prompt box, and the band keeps its numbered buttons (and their instant hotkeys once it has focus).
  - If the held text comes back into the box, only what was added counts as the answer.
  - 20 tests pass. Fresh vague prompts are still held in ~1.3s.

### Break 9: test 7 couldn't start: the check timed out live
- **What broke:** test 7's `make the thumbnail script better` went straight through. The log said `failed · aborted · 3003 ms`: the Haiku call missed the 3-second limit, so the prompt was sent unchanged (correct per the spec, but no questions to press Esc on).
- **Why:** not a slow session. A hidden `/askfirst speed` command timed the real call three times live: **1411, 1320, 1607 ms**. The misses are occasional slow calls: 2 of the last 6 live checks ran past 3 s, while most took ~1.4 s.
- **Fix:** a **backup call**. If Haiku hasn't answered after 1.8 s, the mod sends the same request again and the first answer wins. Both calls end by the limit, so a prompt never waits more than ~3 s. A normal check still costs one call. Every held check now logs how long it took, and the debug log says when the backup won.
- **Caught while fixing:** in the first version a failed backup (its sleep rejecting) failed the whole check even when the first call had answered. The backup can no longer break the check. 20 tests pass, and 5 headless runs were held in 1.3–1.6 s.

### Break 10: the backup didn't save it: both calls missed 3 s
- **What broke:** the next live test 7 run went through unchanged again: `failed · aborted · 3000 ms`, with the backup call from break 9 in place.
- **Why:** if both calls miss, it isn't one unlucky call. Back-to-back calls (`/askfirst speed`) take ~1.4 s, but the first prompt after you've spent a minute reading often misses. Most likely the connection goes cold while you read, and the next call pays for reconnecting.
- **Fix (needs live proof):** a **warm-up while typing**. On your first keystroke after 20+ seconds without a model call, the mod sends a tiny Haiku call (1 token out) from a timer, so the connection is ready when you press Enter. It's skipped in Off mode. The README's "What this mod can access" must say the mod sees keystrokes for this (it sends nothing you type).
