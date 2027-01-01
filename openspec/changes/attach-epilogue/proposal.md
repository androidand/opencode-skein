# TUI epilogue resumes attached sessions by attaching

## Why

When a person leaves a TUI that was attached to a running server (for example a
skein worker's per-worker server), the exit epilogue prints
`opencode -s <session-id>`. That command starts a new standalone instance with
its own embedded server — it does not reattach to the still-running server that
owns the session's live loop, so the "Continue" command cannot actually continue
the conversation the person just left.

## What Changes

- When the TUI was started attached to a server URL, the exit epilogue prints
  `opencode attach <url> -s <session-id>` instead of the bare session flag.
- Standalone (locally embedded server) sessions keep the current epilogue:
  bare `opencode -s <session-id>`, because their server exits with the TUI.

## Impact

Presentation only. The epilogue never prints credentials; a server that
requires a password still takes it from the environment or `-p`, as attach
already does.
