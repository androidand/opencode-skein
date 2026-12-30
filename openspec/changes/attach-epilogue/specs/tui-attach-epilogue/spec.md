# TUI attach epilogue

## ADDED Requirements

### Requirement: The exit epilogue resumes an attached session by attaching
When the TUI exits a session it opened by attaching to a server, the epilogue SHALL print `opencode attach <url> -s <session-id>` for that server. When the TUI ran its own embedded server, the epilogue SHALL keep printing `opencode -s <session-id>`.

#### Scenario: Attached session
- **WHEN** the person leaves a TUI started with `opencode attach http://127.0.0.1:4096 -s ses_123`
- **THEN** the epilogue contains `opencode attach http://127.0.0.1:4096 -s ses_123`

#### Scenario: Standalone session
- **WHEN** the person leaves a locally started TUI session
- **THEN** the epilogue contains `opencode -s <session-id>` and no attach URL
