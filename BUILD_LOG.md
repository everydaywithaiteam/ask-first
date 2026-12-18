# Ask First: build log

## Report back

**Reload a mod after editing it**
- Installed from this folder (as it is now): edit the files, then type `/reload-plugins` in the session. The terminal and Desktop sessions on this Mac both read straight from `~/Claude/AskFirst_mod`, so there's no reinstall and no version bump.
- While developing: `claude --plugin-dir ~/Claude/AskFirst_mod` reloads by itself when you save a file.

**How the hold-and-resend step really works**
- A `prompt.submit` hook can't wait for a person (it has a 10-second budget). So Ask First answers `{ drop: "Ask First is holding this prompt…" }`, keeps the prompt in session state, and draws the questions in the band above the prompt box (`ui.render` on `AbovePrompt`).
- When you answer by **typing** in the prompt box, that submission *becomes* the prompt: `next({ ...e, text: original + answers })`. There's no second send.
- When you answer with a **button**, Escape or Skip all, the mod sends it again with `$.prompt.submit({ text, asUser: true, consent })`, then clears the held text out of the box (break 11).
- If the check fails or takes over 6 s, the hook just calls `next(e)`: the prompt goes through unchanged, with a toast.

**Final file list (12 files in the repo)**
- The mod (6): `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `hooks/hooks.json`, `hooks/register.tsx`, `hooks/rules.ts`, `types/index.d.ts`
- Around it (6): `ask-first.test.tsx` (20 tests), `tsconfig.json`, `README.md`, `LICENSE` (MIT), `BUILD_LOG.md`, `.gitignore`

**The first thing that broke, and the second try**
- `claude plugin validate` refused the module: `$ is passed to "readLog", which is not a function declared at the top of this file`. The helpers were closures inside `register`, and the validator only follows functions declared at the top level.
- Second try: every helper moved to the top level, and validation passed.

**What works differently in the Desktop app**
- **Escape** releases a held prompt only in the terminal (`ui.key` is a terminal event). In the Desktop app, use **Skip all**.
- **The band's buttons** take clicks in the Desktop app. In the terminal's normal layout they need focus first (ctrl+x tab), so you answer by typing `1`–`3`, your own words, `s` or `skip all` in the prompt box. That works on both.
- **`!` prefix:** in the terminal, a leading `!` is Claude Code's shell mode and never reaches the mod, so the skip prefix is `~`. `!` still works where it reaches the mod.
- The install itself is shared: the Desktop app's Code tab (Claude Code 2.1.347) reads the same `~/.claude/settings.json`, where `ask-first@everydaywithai` is enabled.
- Test 13 in the Desktop app: test 1 held a vague prompt with 3 questions (check took 1.8 s). Test 3 went straight through; the local rules cleared it without a model call. Test 6: you answered the three questions (faster runtime, test passes, Python with Pillow), and Claude's reply used them. **Test 13 passes:** the Desktop app behaves the same as the terminal.

**Install commands**
- From this folder (done on this Mac):
  ```bash
  claude plugin marketplace add ~/Claude/AskFirst_mod
  claude plugin install ask-first@everydaywithai
  ```
- From GitHub, once the repo exists (also in the README):
  ```bash
  claude plugin marketplace add everydaywithaiteam/ask-first
  claude plugin install ask-first@everydaywithai
  ```
  or, at the prompt of a session: `/plugin install ask-first --marketplace everydaywithaiteam/ask-first`
- **Test 14 passes:** in a clean Claude config folder (no plugins, no marketplaces), the README's two commands added the marketplace from `everydaywithaiteam/ask-first` and installed the mod, enabled. Every file of the downloaded copy is byte-identical to the code that passed the live tests. (That clean setup had no Claude login, so it couldn't run a session itself.) The repo is public, by your choice.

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

### Break 11: the last two live prompts at 8:22 both timed out at 3000 ms
- **What broke:** with the warm-up from break 10 in place, `make the thumbnail script better` still went through unchanged twice at 8:22 pm: `failed · aborted · 3000 ms`.
- **Why (two things):**
  1. **Haiku 5.5 always thinks.** It can't have thinking off, so every check paid for some reasoning first. The call now asks for `effort: 'low'`, which keeps that short.
  2. **3 seconds was too tight for a real session.** Headless, a check takes ~1.2 s. Later in a live session, with Claude's last reply sent along, first calls took **2.4 s and 2.7 s**, and one backup call took 3.7 s. Those just miss a 3-second limit.
- **Fix:** `effort: 'low'` on the check and the warm-up, and the time limit is now **6000 ms** (code default and the `timeoutMs` option). You'd rather wait 3 more seconds than get no questions. The backup call still goes at 1.8 s.
- **Caught while proving it: the held prompt stayed in the box.** After Escape (or Skip all, or a band button), the held text was still in the prompt box, so the next prompt was typed onto its end: Claude received `make the thumbnail script betterfix the srt`. Now, on release, the mod clears the box if it still holds exactly the held prompt (`$.prompt.read` + `$.prompt.fill`).
- **Two false alarms, for the record:** in one test run, checks "aborted" at ~3000 ms even with the 6000 ms limit. That was my test script pressing Escape 3 s after Enter, which cancels the check. In another, the Mac went to sleep mid-check (macOS power log). The prompt was still sent as typed.
- **Proof:** a fresh interactive `claude` session (the installed mod, no `--plugin-dir`), 5 vague prompts typed key by key, 90 s idle between them, Escape on each hold:

  | # | Prompt | Held | Check took |
  |---|---|---|---|
  | 1 | make the thumbnail script better | yes | 1389 ms |
  | 2 | fix the srt | yes | 1746 ms |
  | 3 | clean up the readme | yes | 1944 ms (backup sent at 1.8 s; first call won) |
  | 4 | improve the intro | yes | 1131 ms |
  | 5 | make this project nicer | yes | 1538 ms |

  Every Escape sent the prompt exactly as typed. 20 tests pass.

## After launch: fixes from the video 19 test runs (Dec 17)

Nine recorded test runs (3 prompts × Off, Rewrite, Ask) and a live re-check afterwards turned up four bugs. All fixed in 0.2.0; 26 tests pass.

### Break 12: Rewrite sent a cut-off prompt
- **What broke:** for `fix the srt`, the card showed a rewrite ending in `…`, and that cut-off text is what Claude got. Claude changed nothing and said the message was cut off.
- **Why:** `capRewrite` kept rewrites to 3× the prompt (at least 120 characters) and cut the rest mid-sentence with `…`. For an 11-character prompt that's 120 characters. The card text is also what gets sent, so the cut reached Claude.
- **Fix:** a rewrite is never cut mid-sentence. The limit is now 3× the prompt or 400 characters, a long rewrite is cut at its last full sentence, and one with no sentence to cut at stays whole. A `…` the model writes itself is removed, and the check now tells the model the rewrite is sent as written: no `…`, no placeholders.

### Break 13: Rewrite guessed wrong on ambiguous prompts
- **What broke:** `do the upload package` became "Build the package for the current project and publish it to the configured registry" (it meant a YouTube upload package). `fix the srt` became a timing fix, the one thing that was fine.
- **Fix:** the check now tells the model to assume only what the prompt, files or last reply support, to keep an ambiguous word (package, deploy, release, upload) instead of picking a meaning, and never to add publishing, deploying, uploading, deleting or sending the prompt doesn't name. When that leaves no real rewrite (empty, or the same as the prompt), Rewrite mode asks its questions instead of showing a card that adds nothing.
- **Live check:** `make the thumbnail script better` got a safe rewrite naming the one matching file. `fix the srt` and `do the upload package` got questions instead of guesses.

### Break 14: Ask's later questions ignored earlier answers
- **What broke:** all three questions were written before the first answer. After answering "YouTube upload package", question 2 still asked about the registry and PyPI.
- **Fix:** after each answer, the mod asks the model again in the background, with the answers so far, and swaps in new versions of the questions still to come. Answered questions never change. If the call is slow, fails, or you've already answered on, nothing changes.
- **Live check:** `do the upload package`, answered "the YouTube upload package…": question 2 went from "How will you know the upload succeeded? (Package shows in registry…)" to "How should I know the YouTube upload package is complete?" within a few seconds. For `fix the srt`, answered "strip the font tags and fix misheard Claude", question 2's options became "No font tags remain / Captions read correctly".
- **Caught while checking it:** a typed answer came back into the prompt box after the drop, so the next answer was typed onto its end. The mod now clears the box after a typed answer, only if it still holds exactly that answer.

### Break 15: `claude -p` prompts were held
- **What broke:** with Ask First installed, `claude -p "<vague prompt>"` printed "Prompt dropped by a hook: Ask First is holding this prompt" and exited. Nobody can answer questions in a `-p` or SDK run.
- **Fix:** non-interactive sessions are never held.

