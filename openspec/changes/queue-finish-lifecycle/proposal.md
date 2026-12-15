# Queue runs finish their work: push, pull request, merge

Builds on `standing-publish-authority` (the policy module) and
`fix-queue-worktree-resolution` (reading a change from its worktree).

## Why

An unattended queue run could not finish a change. In one two-day run with
several sessions on one repository, every change the queue worked ended
quarantined and none reached the default branch, while a session in a plain
prompt loop merged all of its own. Read from the transcripts and the code:

1. **Publishing is fenced everywhere.** The implement brief says "do not push",
   the session denies `git push`, and nothing opens or merges a pull request.
   Agents report that as a blocker and wait for a person who is asleep.
2. **Gate commands come from the wrong place.** With no repo config the queue
   uses the user's global `queue_gate`, so one global `go test ./...` fails
   every TypeScript repository three times and quarantines finished work.
3. **Gates run in the wrong directory.** They run where the loop was started,
   not in the worktree that holds the change.
4. **The commit gate needs `openspec/` in git.** Repositories that keep it
   untracked can never pass.
5. **A plain loop that continues as a queue run forgets its instruction,** and
   the crew charter is written but never included in the brief.
6. **A run does not survive a night.** One failed model turn ends a plain loop.
   In a queue run the same failure counts against the change. The `question` tool
   waits for an answer with no timeout. A session stops when other sessions hold
   the remaining changes.

## What Changes

- A queue run gets publish authority from the repository's policy file, or, when
  there is no file, from a built-in grant for a repository the forge confirms is
  private, personal (not an organization's) and administered by the user. Every
  other repository keeps today's ceiling unchanged.
- The grant covers ordinary pushes of non-default branches. Force-push, the
  default branch, tags, releases, deploys and remote or credential changes stay
  denied. `gh pr merge` stays denied to the model: the driver merges.
- A new `finish` gate: the driver pushes, the agent reviews and opens the pull
  request, the driver classifies risk from the changed paths. Low risk is merged
  when checks pass. High risk is left open for the user and the run moves on.
- Gate commands resolve in this order: run options, the repo's own config, what
  the repo's files show, the user's global config, the built-in default.
- Gates run in the change's worktree.
- The instruction given to `/loop` is kept after the handoff, and a crew run
  includes its charter.
- A failed model turn is retried with a growing wait, without using an iteration
  or a strike. An unattended session that asks a question is told to decide. A
  loop that moved on to the backlog waits for new work instead of stopping.

## Not in this change

- A merge under a policy FILE. That needs the recorded evidence `mayMerge`
  demands; such a pull request is left open.
- A claim shared with sessions outside the queue.
- Narrowing the never-list patterns that also match harmless commands.
- Removing the worktree after a merge.
