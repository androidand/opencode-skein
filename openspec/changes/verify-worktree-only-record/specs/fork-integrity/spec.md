# Spec delta: fork-integrity (verify-worktree-only-record)

## ADDED Requirements

### Requirement: Recording divergence is refused under `--worktree-only`

A command that rewrites `divergence.accepted` MUST refuse to run together with `--worktree-only`,
because a recorded pin is HEAD content while that flag compares the working copy. The refusal exits
non-zero before any file is read or written, and points at the command that can actually succeed.

#### Scenario: The flag combination is refused and writes nothing
- **WHEN** `bun run fork:verify --worktree-only --record-divergence` runs, or the same with `--accept-divergence`
- **THEN** the run exits 2 and prints that the flags cannot be combined and to drop `--worktree-only` to re-pin
- **AND** it prints neither `re-pinned` nor `re-baselined`
- **AND** `fork/manifest.json` is byte-identical to the bytes read before the run

#### Scenario: Recording still works without the flag
- **WHEN** `bun run fork:verify --record-divergence` runs without `--worktree-only`
- **THEN** the accepted entries are re-pinned from HEAD content

### Requirement: A failure names the state it compared against

Each `fork:verify` failure section MUST state the source the comparison used: `HEAD` in default and
`--strict` mode, the working copy under `--worktree-only`. A message that blames `HEAD` for a
mismatch found in the working copy sends the reader to fix a state that is already correct.

#### Scenario: The drifted header says working copy under the flag
- **WHEN** an accepted entry's working copy no longer matches its pin and the run uses `--worktree-only`
- **THEN** the section header reads `ACCEPTED DIVERGENCE CHANGED (an accepted exemption no longer matches the working copy)`
- **AND** the remedy line says the re-pin command must be run without `--worktree-only`

#### Scenario: Default mode still names HEAD
- **WHEN** the same mismatch is detected in a default run
- **THEN** the section header reads `ACCEPTED DIVERGENCE CHANGED (an accepted exemption no longer describes HEAD)`

### Requirement: The integrity gate's own tests run on push

Because no CI workflow and no `bun turbo test` task covers `script/`, `.husky/pre-push` MUST run
`bun test ./script/fork-verify.test.ts` before `bun run fork:verify`. A gate guarded only by tests
that nobody is obliged to run is a gate that regresses silently.

#### Scenario: The hook runs the gate's tests
- **WHEN** `.husky/pre-push` is read
- **THEN** it contains `bun test ./script/fork-verify.test.ts` before `bun run fork:verify`

#### Scenario: The union-vs-stale decision is protected by an assertion
- **WHEN** an accepted entry is pinned to content committed in HEAD while the worktree has been reverted to the baseline
- **THEN** `acceptedStatus` with the worktree-only view of `diffed` reports that file as `stale`
- **AND** `acceptedStatus` with `diffedFiles` reports `stale: []`
- **AND** neither view reports it as `drifted`
