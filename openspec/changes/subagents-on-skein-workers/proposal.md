# Run overflow subagents as skein workers

## Why

A subagent whose own host is full needs somewhere to run that is not someone else's session.
skein's `one-off-workers` change provides that: a queued, attachable worker that returns an answer.

## What Changes

- When the parent's local host has no free slot, the task tool runs the subagent with `skein spawn`.
- The task's metadata names the worker, so it can be attached from opencode.
- Peer delegation is removed: its config key, envelopes, reply registry and hosted-subagent handler.

## Impact

Needs skein `one-off-workers` installed. Supersedes `peer-capacity-subagents` and replaces
`peer-delegation-opt-in`. `send_peer_message` between agents is unchanged.
