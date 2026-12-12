## ADDED Requirements

### Requirement: A change is resolved to the directory its work lives in
The queue SHALL resolve each change to the directory that actually holds its
work: the linked worktree that has the change's branch checked out, when one
exists, and otherwise the copy under the repository root. Every consumer of a
resolved change — the brief, the implement and verify gates, the commit gate's
working directory, and quarantine handling — SHALL read from that directory.

Branch matching SHALL NOT depend on a branch prefix the repository does not use:
a worktree matches when its branch is the change slug or ends in the change
slug, and an exact match SHALL win over a prefixed one.

#### Scenario: change worked in a linked worktree
- **WHEN** the repository root is on an unrelated branch whose copy of the
  change's `tasks.md` is stale, and a linked worktree has the change's branch
  checked out with a newer `tasks.md`
- **THEN** `resolveQueue` reports the worktree's change directory and the
  worktree's tasks

#### Scenario: the implement gate agrees with the worktree
- **WHEN** the root's copy of a change has one unchecked task and the worktree's
  copy has a different one
- **THEN** `evaluateImplement` reports the worktree's unchecked task, not the
  root's

#### Scenario: no worktree holds the branch
- **WHEN** no linked worktree has the change's branch checked out
- **THEN** `resolveQueue` falls back to the change directory under the
  repository root, as it did before

### Requirement: The queue fingerprint stays free of git
`queueFingerprint` SHALL NOT shell out to git. It is polled every 250ms by
idle-watch, and a change worked in a linked worktree SHALL be picked up by the
backoff expiry that re-resolves the queue, not by the fingerprint.

#### Scenario: a worktree edit does not move the fingerprint
- **WHEN** a change's `tasks.md` is edited in its worktree and the repository
  root's copy is untouched
- **THEN** `queueFingerprint` returns the same value before and after