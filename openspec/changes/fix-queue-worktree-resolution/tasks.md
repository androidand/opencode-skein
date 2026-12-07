# Tasks: Fix the spec queue reading a change from the wrong directory

Run every `bun test` from `packages/opencode` — the root `bunfig.toml` sets
`[test] root = "./do-not-run-tests-from-root"`.

## Phase 1: Reproduce

- [x] 1.1 Write a failing test: a change whose branch is checked out in a linked worktree, with the root on an unrelated branch
  - Validation: `bun test test/loop/queue-worktree.test.ts`
  - Done: `test/loop/queue-worktree.test.ts` builds a temp repo on `dev` carrying a stale `tasks.md`, adds a linked worktree on `change/change-a` carrying a fresh one, and asserts `resolveQueue`, `evaluateImplement` and `queueFingerprint` against it. Observed failing 5/7 before the fix, including `unchecked tasks remain: stale on dev` from `evaluateImplement` — the same failure seen live against a downstream repo. The `loop/` case passed even then, because `branch-read.ts` hardcodes that prefix.

## Phase 2: Fix

- [x] 2.1 Map change slug to the worktree holding its branch, from one git call
  - Validation: `bun test test/loop/queue-worktree.test.ts`
  - Done: `changeWorktrees(root)` in `branch-read.ts` parses `git worktree list --porcelain`. A worktree matches when its branch is the slug or ends in `/<slug>`; an exact match wins. Detached worktrees are skipped.
- [x] 2.2 Resolve a change to its worktree's directory
  - Validation: `bun test test/loop/queue-worktree.test.ts`
  - Done: `changeDirectory(root, slug, worktrees?)` returns the worktree's change directory when one holds the branch and carries the change, else the copy under root.
- [x] 2.3 Point `resolveQueue` at the resolved directory
  - Validation: `bun test test/loop/queue-worktree.test.ts`
  - Done: `directory` comes from `changeDirectory`, and the worktree map is computed once per resolve and passed down so each change costs no extra spawn. This is what fixes the gate and the brief, since both derive from `change.directory`.
- [x] 2.4 Read `tasks.md` through the worktree
  - Validation: `bun test test/loop/branch-read.test.ts`
  - Done: `readChangeFile` tries the worktree first, then `loop/<slug>` via `git show`, then the working tree. The four pre-existing `branch-read` tests still pass.
- [x] 2.5 Stop `retryQuarantined` reconstructing the path by hand
  - Validation: `bun test test/loop/spec-queue.test.ts`
  - Done: it resolves through `changeDirectory` like every other caller.

## Phase 3: Keep the hot path cheap

- [x] 3.1 Do not put git in `queueFingerprint`
  - Validation: `bun test test/loop/queue-worktree.test.ts`
  - Done: an earlier attempt resolved worktrees in the fingerprint and timed out `cross-repo-config.test.ts` at its 5s cap — idle-watch calls it every 250ms slice. Reverted; the backoff expiry already re-resolves changes the fingerprint cannot see. A test pins the decision.
- [x] 3.2 Keep `showRef` to a single prefix
  - Validation: `bun test test/loop/loop.test.ts`
  - Done: trying `loop/`, `change/` and `skein/` cost three `git show` spawns per change per resolve and made `loop.test.ts` fail a different timing-sensitive test on each run. Prefix-agnostic matching lives in `changeWorktrees`, which reads the branch rather than guessing it.

## Phase 4: Verify

- [x] 4.1 Full loop suite
  - Validation: `bun test test/loop/`
  - Done: 308 pass, 1 fail. The failure is `a repo with no queue_gate uses built-in defaults, not another repo's config`, a 5000ms timeout proven pre-existing by stashing this change and re-running it on the base (17 pass / 1 fail there too). Suite runtime fell from 113s to 81s once the extra spawns were cut.
- [x] 4.2 Typecheck
  - Validation: `bun run typecheck`
  - Done: `tsgo --noEmit` clean.
- [x] 4.3 Lint and architecture
  - Validation: `bunx oxlint packages/opencode/src/loop/spec-queue/branch-read.ts packages/opencode/src/loop/spec-queue/queue.ts packages/opencode/test/loop/queue-worktree.test.ts`
  - Done: 1 warning, on `queue.ts:259` (`as QueueChange`), a line this change does not touch. Repo-wide `bun run lint` reports 2 errors, both in `packages/app/e2e/regression/file-browser-sidebar-tab-switch.spec.ts`. `bun run arch:check` reports no dependency violations across 2884 modules.