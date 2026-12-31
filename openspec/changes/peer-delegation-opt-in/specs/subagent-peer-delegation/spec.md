## ADDED Requirements

### Requirement: Subagents stay with their owner unless delegation is switched on
A subagent SHALL NOT be sent to another session unless `experimental.peer_delegation` is `true`.

#### Scenario: Full host, default configuration
- **WHEN** the parent's local host has no free slot and an idle peer session exists
- **THEN** the task fails with "No capacity for subagent" and the peer receives nothing

### Requirement: A free host keeps the task
The task tool SHALL NOT delegate while the parent's host has a free slot.

#### Scenario: Opted in with a free slot
- **WHEN** delegation is on, an idle peer exists and the parent's host has a free slot
- **THEN** the subagent runs on the parent's host

### Requirement: The requested reply is accepted
The reply header a delegation request asks for SHALL be one the parser accepts.

#### Scenario: Peer copies the header
- **WHEN** a peer replies with exactly the requested header followed by its result
- **THEN** the task returns that result
