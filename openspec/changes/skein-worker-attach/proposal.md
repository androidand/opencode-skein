# Attach to the skein worker that holds a model host

## Why

`/models` marks a host as busy without saying why. When a skein worker holds it there is no session
in sight, and the only way in is to know about `skein agents` and `skein attach`.

## What Changes

- Model rows on a host with a running skein worker name the worker.
- Selecting such a row offers to attach to each worker on that host, or to use the model anyway.
- Attaching hands the terminal to `skein attach <id>` and returns to opencode when it exits.

Workers come from skein's local registry, so only workers started on this machine are offered.
The error shown in a chat when a host is already busy is unchanged.
