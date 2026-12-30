## 1. Epilogue names the attach command

- [x] 1.1 Failing test: epilogue for an attached session prints `opencode attach <url> -s <id>` (red before, green after)
- [x] 1.2 Thread the attached server URL from the TUI entry to the epilogue; standalone sessions unchanged

## Verification

- The epilogue unit test passes, with the new case red on the old code (revert check)
- Public-repo hygiene: no private addresses, home paths, or credentials in code, tests, or commit messages
