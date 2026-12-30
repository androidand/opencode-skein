# Show skills in the TUI slash autocomplete

## Why

Skills such as `/start` and `/pr` run when typed in full, but the TUI autocomplete skips every
skill-sourced command, so they look like they do not exist. Claude Code lists them as you type.

## What Changes

- After at least one character following `/`, matching skills are offered, labelled `:skill`.
- A bare `/` lists the same commands as before, so a large skill library does not bury them.
- A skill that shares a name or alias with a built-in slash command is not listed twice.

The `/skills` dialog is unchanged. The `run --interactive` footer keeps its own skills menu.
