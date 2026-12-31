# Peer delegation is opt-in

## Why

On 2026-12-31 ten `@reviewer` subagents were all sent to other sessions instead of running as
subagents, and nine of them hit the 600 s deadline with no answer (the tenth went to a Claude
session that did not answer either). One went into an unrelated repository's session, eight into one
idle session whose model no longer existed. Delegation was on by default, ran whenever placement
found no other host, and picked any idle session.

The reply path was also broken: the request told the peer to answer with a header the parser
rejects, so no delegated reply was ever accepted. The tests did not notice because their fake
provider was never wired in.

## What Changes

- `experimental.peer_delegation` defaults to `false`.
- The delegation that ran before the parent's capacity was checked is removed.
- The requested reply header carries an `id`, so an opted-in delegation can settle.
- The delegation tests exercise the real path.

## Impact

With the default, a full local host refuses a subagent with "No capacity" instead of handing it away.
Replaced by `subagents-on-skein-workers`.
