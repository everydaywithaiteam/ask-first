# Ask First

**Catches your vague prompts and asks up to 3 quick questions before Claude guesses.**

<!-- Demo GIF goes here -->
![Ask First demo](docs/demo.gif)

A mod for Claude Code. It works in the terminal and in the Desktop app's Code tab.

## Install

From a shell:

```bash
claude plugin marketplace add everydaywithaiteam/ask-first
claude plugin install ask-first@everydaywithai
```

Or in one line, at the prompt of a Claude Code session:

```
/plugin install ask-first --marketplace everydaywithaiteam/ask-first
```

Start a new session afterwards. The mod loads in every new session, in the terminal and in the Desktop app's Code tab.

## The three modes

| Command | What happens |
|---|---|
| `/askfirst ask` (default) | If your prompt is missing something important, Ask First holds it and shows 1–3 short questions above the prompt box. Type `1`–`3` to pick an answer, type your own words, `s` to skip a question, or `skip all`. After each answer, the questions still to come are rewritten to build on it. Your prompt is then sent with your answers added. Clear prompts go straight through. |
| `/askfirst rewrite` | Shows a rewritten version of your prompt that fills the gaps. `1` sends the rewrite, `2` puts it in the box to edit, `3` sends yours. What's on the card is exactly what gets sent. If the prompt is too ambiguous to rewrite safely, it asks the questions instead. |
| `/askfirst off` | Everything goes straight through. |

The mode is remembered between sessions. Prompts in `claude -p` and SDK runs are never held, since nobody is there to answer.

It checks for four gaps: **goal** (what you want), **effort** (quick or thorough), **done** (how Claude knows it's finished) and **context** (which file or project, only when it can't be worked out).

**Skip it once:** start the prompt with `~`, as in `~fix the srt`. The `~` is removed before sending. (In the terminal, a leading `!` switches Claude Code to shell mode, so `~` is the skip key there.)

Slash commands and very short replies such as `yes` or `1` always go through. **Escape** or **Skip all** sends your prompt as you typed it. If the check fails or takes longer than 6 seconds, your prompt is sent unchanged. Ask First never loses a prompt.

## The recap

`/askfirst recap` shows the last 7 days: how many prompts were checked, how many were held, which gaps you leave out most, and one plain sentence about the top one.

## Settings

Run `/plugin configure ask-first@everydaywithai`:

- **Model**: the model that writes the questions (default: the newest Haiku).
- **Check time limit (ms)**: default 6000.
- **Store prompt text in the log**: off by default.

## What this mod can access

- **The prompts you type.** It reads each prompt to decide whether it's vague.
- **Claude.** It sends the prompt, the end of Claude's last reply and a list of file names in your project to Claude (Haiku) to write the questions. This is the only thing that leaves your Mac, and it uses your existing Claude Code login.
- **Your keystrokes, only as a signal.** When you start typing after a pause, it sends a tiny warm-up call so the check is fast. It sends nothing you type in that call.
- **A local log** in its data folder: the time, the mode, which gaps were missing and what you did. Prompt text is not stored unless you turn that setting on.

Nothing else. Everything stays on your computer apart from that model call.

**Note:** Claude Code mods aren't sandboxed. They run with your permissions, like any code you install. Read the code before you install a mod.

## Uninstall

```bash
claude plugin uninstall ask-first@everydaywithai
claude plugin marketplace remove everydaywithai
```

## License

MIT
