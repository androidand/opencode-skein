# Tasks

- [x] 1.1 Grant: private default, resolve order, push-only closing denies, `-u` pushes.
- [x] 1.2 Split `deniesPush` from the unattended marker; keep credentials under a grant.
- [x] 2.1 Detect gate commands; repo config and detection before global config.
- [x] 2.2 Run gates in the change's worktree; match `<issue>-<slug>` branches.
- [x] 2.3 Commit gate accepts an ignored `openspec/`.
- [x] 3.1 Risk classification from the diff.
- [x] 3.2 Finish gate: push, pull request, review line, checks, merge or leave open.
- [x] 4.1 Briefs state the granted lifecycle; crew charter and loop prompt reach the brief.
- [x] 4.2 Retry failed turns, answer unattended questions, keep watching.
- [x] 5.1 Full loop test against a local remote and a stand-in `gh`.
- [x] 5.2 Typecheck, loop, policy and permission tests pass.

5.2 result: typecheck clean. `test/loop`, `test/policy`, `test/permission` and
`test/tool` pass. In `test/session`, two "preserves metadata" tests fail with and
without this change, and two subtask tests fail now and then (one was seen failing
without it too). Each main fix was reverted once and its test failed.
