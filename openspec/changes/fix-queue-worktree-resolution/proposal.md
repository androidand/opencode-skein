# Fix: the spec queue reads a change from the wrong directory

## Why

A change's `tasks.md` is a property of its branch, and a branch is checked out in
exactly one worktree. `resolveQueue` assumed the change lives under the repo root
the loop was started in, so it read `<root>/openspec/changes/<slug>/tasks.md` —
whatever branch the root happens to hold.

Repos that mandate one worktree per change keep every change in a linked
worktree, so `git worktree list` shows each `change/<slug>` branch checked out
under a sibling directory and the root holds something else entirely. For those
repos the loop reads a stale copy on every iteration:

- the brief names a task that is already done, and the agent re-does it;
- `evaluateImplement` fails with `unchecked tasks remain: <stale tasks>`, so the
  change can never advance no matter how much work lands;
- `evaluateCommit` runs `git status --porcelain` in the root, reporting another
  session's uncommitted files as this change's dirt.

Observed live on 2026-12-07 against a downstream repo: a change had tasks 0-4
implemented, tested and committed in its worktree, and the loop still reported
"Next unchecked task: 0" and `unchecked tasks remain: 0, 1, 2, ... 12` for
thirteen consecutive iterations.

`fix-queue-branch-awareness` fixed the read for one repo's convention and left
the other two causes in place:

1. `branch-read.ts` hardcoded `loop/<slug>`. Repos impose their own prefixes —
   `change/` and `skein/` are both seen in the wild — so the branch-aware read
   never fired and every read silently degraded to the working tree.
2. `evaluateImplement` and `evaluateVerify` read `change.directory/tasks.md`
   with a plain `fs.readFileSync`, bypassing `readChangeFile` entirely. The
   completion check was the least branch-aware path in the module.

## What changes

One resolver, because `change.directory` is already the handle every consumer
uses — `gates.ts` and `brief.ts` both derive from it.

`changeWorktrees(root)` maps change slug to the worktree holding its branch, from
a single `git worktree list --porcelain`. A worktree matches when its branch is
the slug or ends in `/<slug>`, so no prefix has to be guessed; an exact match
wins. `changeDirectory(root, slug)` returns that worktree's change directory, or
the copy under root when no worktree holds the branch.

`resolveQueue` sets `directory` from it, which fixes the gate, the brief's read
and the commit gate's cwd together. `retryQuarantined` stops reconstructing the
path by hand.

## What deliberately does not change

`queueFingerprint` stays free of git. Idle-watch calls it every 250ms poll slice,
and a git spawn there is a latency regression in the hot path — measured, it
timed out `cross-repo-config.test.ts` at its 5s cap. A worktree edit is the same
blind spot as a change that only exists on a branch, and idle-watch already
covers that class by re-resolving when the backoff expires. A test pins the
decision so it is not "fixed" later.

`showRef` keeps trying only `loop/<slug>`. It is the last-resort path, reached
only when no worktree holds the branch; probing several prefixes there would cost
three `git show` spawns per change per resolve. Prefix-agnostic matching lives in
`changeWorktrees`, which reads the branch instead of guessing it.

## Out of scope

Queue *discovery* still scans `<root>/openspec/changes`, so a change that exists
only in a worktree and never on the root's branch is still invisible. That is a
pre-existing limitation and not what was observed; resolution is what was wrong.