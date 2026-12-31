# Design

- **Trigger:** only "no-slot". A free host, a pinned model and resumed sessions behave as today.
- **Without skein** (missing, too old, engine stopped): the existing "No capacity" error, with why.
- **Permissions:** the subagent's effective rules are passed to `spawn`, which refuses what would
  have been asked.
- **Deadline:** the task's own timeout starts when the worker starts, not while queued.
- **Result:** the worker's answer is the task result. The child session created for the task only
  records which worker ran it; the transcript lives on the worker's server.
- **Attach:** reuse the model picker's `skein attach` hand-off from the task's row.

## Open question
The transcript being on the worker's server means it is gone from the parent's session tree once the
worker exits. Keeping it needs the worker to run against the caller's server, which would give up
`skein attach` from elsewhere. Proposed: accept it, and keep the worker log path in the metadata.
