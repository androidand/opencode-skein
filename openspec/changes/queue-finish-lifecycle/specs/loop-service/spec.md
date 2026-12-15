## ADDED Requirements

### Requirement: A queue run publishes only under a grant
The queue SHALL give a session push authority only under a valid publish policy
file, or when no file exists and the forge confirms that the repository is
private, not owned by an organization, and administered by the user.

#### Scenario: personal private repository
- **WHEN** no policy file exists and the forge reports a private personal repository
- **THEN** pushing a non-default branch is allowed
- **AND** force-push, pushing the default branch, tags, releases and `gh pr merge` are denied

#### Scenario: public or organization repository
- **WHEN** no policy file exists and the repository is public or owned by an organization
- **THEN** the session has the same ceiling as before this change

#### Scenario: rejected policy file
- **WHEN** a policy file exists and is refused
- **THEN** nothing is granted, even for a private repository

### Requirement: A granted change is finished, not left on a branch
Under a grant, the queue SHALL push the change's branch, require a pull request
that records who reviewed it, and then merge it or leave it for the user
according to its risk.

#### Scenario: low risk
- **WHEN** the pull request is open, records a review, its checks pass and its risk is low
- **THEN** the driver merges that exact head commit

#### Scenario: high risk
- **WHEN** the changed paths are high risk
- **THEN** the pull request stays open, the report says it waits for the user, and the run continues with the next change

#### Scenario: checks fail
- **WHEN** a check fails
- **THEN** nothing is merged and the failure returns to the implement gate

### Requirement: Gate commands fit the repository
The queue SHALL prefer commands from the run, then the repository's own config,
then commands detected from the repository's files, before the user's global config.

#### Scenario: global Go command in a TypeScript repository
- **WHEN** the global config says `go test ./...` and the repository has a `package.json` with a `test` script
- **THEN** the test gate runs that script

### Requirement: Gates run where the change lives
The queue SHALL run a change's gates in the worktree that holds its branch.

#### Scenario: change in a linked worktree
- **WHEN** the loop was started in the main checkout and a linked worktree holds the branch
- **THEN** the gates run in the linked worktree

### Requirement: An untracked spec folder does not block the commit gate
When git ignores the change's folder, the commit gate SHALL require commits ahead
of the default branch instead of a commit that touches that folder.

#### Scenario: ignored openspec
- **WHEN** `openspec/` is ignored and the branch has commits ahead
- **THEN** the commit gate passes

### Requirement: The operator's instruction survives the handoff
When a prompt loop continues as a queue run, its prompt SHALL be the standing
instruction of every later brief, and a crew run's brief SHALL contain the crew charter.

#### Scenario: plain loop continues into the backlog
- **WHEN** a prompt loop completes with planned work remaining
- **THEN** the next brief contains the original prompt and the crew charter

### Requirement: A run survives without a person
A loop SHALL retry a failed model turn with a growing, capped wait before it gives
up, and the failed turn SHALL NOT use an iteration or count against a change. A
question asked by an unattended session SHALL be answered at once with an
instruction to decide, unless the user chose to be asked. A loop that moved on to
the backlog SHALL keep watching when no change is available to it.

#### Scenario: the model server restarts
- **WHEN** several turns in a row fail and a later one works
- **THEN** the loop continues and the change is not quarantined

#### Scenario: the agent asks a question at night
- **WHEN** an unattended session calls the question tool
- **THEN** it gets an answer at once that tells it to decide and continue

#### Scenario: other sessions hold every open change
- **WHEN** nothing is left for this session to claim
- **THEN** it waits for new work and does not end
