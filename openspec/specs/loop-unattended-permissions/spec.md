# loop-unattended-permissions Specification

## Purpose
TBD - created by archiving change loop-unattended-permission-asks. Update Purpose after archive.
## Requirements
### Requirement: A session with nobody to answer never blocks on an undecided permission ask
A session whose run has no human to answer a prompt SHALL have its undecided ask rules decided
rather than left on a Deferred with no timeout. That covers a /loop run's own session and every
subagent spawned under one while it runs. An explicit deny from any source, a role's rules or
the queue ceiling, SHALL be evaluated before this and SHALL still fail the call.

#### Scenario: A loop iteration reaches a permission nobody was asked about
- **WHEN** a loop-marked session asks for a permission whose rule resolves to `"ask"`
- **THEN** the ask is settled by the session's policy instead of waiting for a `reply()` that
  will never arrive, and the run carries on

#### Scenario: An explicit deny is untouched
- **WHEN** a marked unattended session asks for something an explicit rule denies
- **THEN** the call fails as it did before this requirement, and no unattended mode turns that
  denial into an allow

#### Scenario: A subagent inherits the guarantee
- **WHEN** a subagent is spawned from a session that is marked unattended
- **THEN** that subagent is marked with the parent's policy, and it is unmarked when it ends —
  success, error or interrupt — so a long-running server's registry does not grow

### Requirement: The default for an unattended session is scoped, not unlimited
An unattended session SHALL default to `scoped`: allow a closed list of permissions an agent
working inside its own project needs, and refuse everything else, including a permission the
policy has never heard of. Opting wider SHALL be an explicit configuration choice. A refusal
SHALL be returned as a rule that names the way out, so the agent decides without the permission
or records the need rather than retrying.

#### Scenario: In-project work proceeds
- **WHEN** a scoped session asks for `bash`, `read`, `edit`, `glob`, `grep`, `lsp`, `todowrite`,
  `task` or `skill`
- **THEN** the ask is allowed

#### Scenario: Reaching outside the project is refused
- **WHEN** a scoped session asks for a permission that is not on the closed list — a network
  tool, a directory outside the project, or a permission this policy does not name
- **THEN** the ask is denied, unless that permission was listed explicitly as an extra allowance

#### Scenario: A refusal tells the agent what to do instead
- **WHEN** a scoped session is refused a permission
- **THEN** the denial names the permission and points at recording the need and moving on, so
  the refusal is information rather than a silent stop

### Requirement: A scoped session does not reach secrets
A scoped session SHALL be refused the read or edit of a credential or private-key file even
though `read` and `edit` are otherwise allowed, and SHALL NOT be refused an ordinary file that
merely looks like one. The refusal is a permission decision and not a sandbox: `bash` remains
available to an unattended run, so this requirement SHALL NOT be described as preventing an
unattended run from reaching a secret through a shell.

#### Scenario: A dot-env file is refused
- **WHEN** a scoped session asks to read or edit `.env` or `.env.local`
- **THEN** the ask is denied

#### Scenario: A sample file is not a secret
- **WHEN** a scoped session asks to read `.env.example`, `.env.sample` or `.env.template`
- **THEN** the ask is allowed

#### Scenario: An ordinary file named `.key` is not a private key
- **WHEN** a scoped session asks to read a translation catalogue such as `en.key`
- **THEN** the ask is allowed, and a file whose name says it is a private key — `server.key`,
  `id_ed25519`, `credentials.json` — is denied

### Requirement: The unattended mode comes from configuration and never widens on bad input
The mode SHALL be taken from `experimental.unattended_permissions`, with `auto_mode: true`
meaning full auto and anything else meaning scoped. An unrecognised value SHALL fall back to
`scoped` and never to a wider mode. A global auto mode SHALL keep its existing meaning of full
auto for every session, so `off` is reachable only when auto mode is off.

#### Scenario: An explicit mode is honoured
- **WHEN** configuration sets `experimental.unattended_permissions` to `full` or `off`
- **THEN** the marked session's policy carries that mode

#### Scenario: A value that is not a mode
- **WHEN** configuration sets `experimental.unattended_permissions` to anything else
- **THEN** the policy is `scoped`, not the wider mode the typo might have meant

#### Scenario: Auto mode still means auto mode
- **WHEN** `auto_mode` is on
- **THEN** the session is treated as full auto, and a per-session `off` does not narrow a global
  auto mode

### Requirement: The tool layer consults the unattended policy instead of skipping the question
The layer in front of `Permission.ask` SHALL consult an unattended session's policy rather than
skipping the ask. A session that is not marked SHALL keep its earlier behaviour: allowed when
the queue ceiling or global auto mode applies, asked otherwise.

#### Scenario: The main queue mode is covered
- **WHEN** a session carries the queue ceiling and is marked unattended
- **THEN** its policy decides the undecided ask, rather than the ceiling short-circuiting the
  question before the policy is read

#### Scenario: An ordinary attended session is unchanged
- **WHEN** a session is not marked unattended and has no ceiling or auto mode
- **THEN** the ask still reaches a human

