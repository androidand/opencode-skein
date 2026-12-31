## ADDED Requirements

### Requirement: Overflow runs as a skein worker
When the parent's local host has no free slot, the task tool SHALL run the subagent as a skein
one-off worker and return its answer.

#### Scenario: Host full
- **WHEN** skein is running and the parent's host has no free slot
- **THEN** the subagent runs as a worker, and the task names it

#### Scenario: skein unavailable
- **WHEN** skein cannot take the request
- **THEN** the task fails with "No capacity for subagent" and the reason

### Requirement: No other session receives subagent work
The task tool SHALL NOT send a subagent to a session it did not create.

#### Scenario: Idle peers present
- **WHEN** idle sessions exist and the parent's host is full
- **THEN** none of them receives the task

### Requirement: The worker can be attached from the task
A task running on a worker SHALL offer to attach to it.

#### Scenario: Attach
- **WHEN** the user picks a running task that has a worker
- **THEN** opencode hands the terminal to `skein attach` and returns afterwards
