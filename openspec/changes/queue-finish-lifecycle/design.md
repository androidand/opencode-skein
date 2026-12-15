# Design

## Authority

`PublishPolicy.resolve(directory)` returns a grant and where it came from:
`file` or `private`. Only an ABSENT file reaches the private default; a file that
exists and is refused grants nothing, so a typo cannot widen authority.

The private default asks the forge for visibility, organization and permission.
Any failure is no grant. It is asked again before a push or merge, because a
repository can be made public while a run is going.

Session rules are the queue's own ceiling followed by the policy's rules, so the
last match decides. Closing denies match the push command only: matching
`* HEAD *` on every command would also refuse `git diff HEAD`.

`deniesPush` had two jobs: "this session is unattended" and "remove its
credentials". A granted session is the first and not the second, so they are now
two functions.

## Risk

Computed from `git diff` against the default branch, not from what the agent
says. Authentication, secrets, migrations, CI, deployment and large deletions
are high. An unreadable or empty diff is high. This is deliberately one small
pure function, so a better classifier can replace it.

## Why the driver merges

A shell pattern cannot see the risk class, the checks or the head commit. The
merge names the exact head commit, so a push in between is refused by the forge.

## Limits

- The "Review:" line is the agent's own statement. The run asks another session for
  a review but does not wait for the answer.
- The worktree stays after a merge. With a tracked `openspec/`, the main checkout
  still shows the change as open until it is updated, and the worktree is what
  tells the queue that it is done.
- A granted session keeps its credentials, so a script that pushes on its own is
  not stopped by the rules.
- The `scoped` permission mode refuses paths outside the project, which includes a
  worktree placed elsewhere. Such a run needs `auto_mode` or
  `unattended_allow: external_directory`.
