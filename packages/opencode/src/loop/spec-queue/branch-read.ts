// Locating and reading a change's files.
//
// A change's tasks.md is a property of its branch, and a branch is checked out
// in exactly one worktree. Two things follow, and the queue used to get both
// wrong:
//
//   1. The directory a change's work lives in is not necessarily under the repo
//      root the loop was started in. Repos that mandate one worktree per change
//      keep every change in a linked worktree, so the root checkout holds some
//      unrelated branch's copy.
//   2. The branch prefix is a per-repo convention, not a skein one. The same
//      repo can have change/, skein/ and loop/ checked out at once, so a prefix
//      skein guesses is a prefix that is sometimes wrong.
//
// `changeWorktrees` answers "which worktree holds which change's branch?" with
// one git call, and everything else is built on it:
//
//   changeWorktree(root, slug)   the one worktree, or undefined
//   changeDirectory(root, slug)  the change's directory, worktree when there is one
//   readChangeFile(root, slug, relPath)
//       1. the worktree that holds the branch
//       2. loop/<slug>:<relPath> via `git show`, the last-resort branch read
//       3. <root>/<relPath>, the working tree
//
// Nothing here throws: a failed git read degrades to the next source, and a
// working tree that is also empty is simply `undefined`.

import fs from "fs"
import path from "path"

/** Absolute paths under root, relative to the change directory. */
export type ChangeRelPath = string

/**
 * Maps change slug to the worktree that holds its branch.
 *
 * A worktree matches when its branch is exactly the slug or ends in
 * `/<slug>`, so no prefix has to be known. An exact match wins over a prefixed
 * one, and both win over a branch that puts an issue number first
 * (`feat/12-<slug>`). Detached worktrees are skipped: they hold no branch.
 */
export function changeWorktrees(root: string): Map<string, string> {
  const candidates = new Map<string, { worktree: string; rank: number }>()
  const git = trySpawn(root, ["worktree", "list", "--porcelain"])
  if (!git || git.exitCode !== 0) return new Map()

  let current: { path?: string; branch?: string } = {}
  const flush = () => {
    const { path: worktree, branch } = current
    current = {}
    if (!worktree || !branch) return
    const segments = branch.replace(/^refs\/heads\//, "").split("/")
    const slug = segments[segments.length - 1]
    if (!slug) return
    const offer = (name: string, rank: number) => {
      const held = candidates.get(name)
      if (!held || rank > held.rank) candidates.set(name, { worktree, rank })
    }
    offer(slug, segments.length === 1 ? 2 : 1)
    const numbered = slug.match(/^\d+-(.+)$/)?.[1]
    if (numbered) offer(numbered, 0)
  }

  for (const line of git.stdout.split("\n")) {
    if (line === "") {
      flush()
      continue
    }
    const space = line.indexOf(" ")
    const key = space === -1 ? line : line.slice(0, space)
    const value = space === -1 ? "" : line.slice(space + 1)
    if (key === "worktree") current.path = value
    else if (key === "branch") current.branch = value
  }
  flush()

  const found = new Map<string, string>()
  for (const [slug, held] of candidates) found.set(slug, held.worktree)
  return found
}

/** The worktree holding <slug>'s branch, or undefined when none has it checked out. */
export function changeWorktree(root: string, slug: string): string | undefined {
  return changeWorktrees(root).get(slug)
}

/**
 * The directory <slug>'s change lives in.
 *
 * The worktree when one holds the branch and actually carries the change;
 * otherwise the copy under root, which is what every caller assumed before.
 * `worktrees` is the precomputed map from `changeWorktrees`, for callers that
 * resolve many slugs and want the single git call rather than one per change.
 */
export function changeDirectory(root: string, slug: string, worktrees?: Map<string, string>): string {
  const relative = path.join("openspec", "changes", slug)
  const worktree = (worktrees ?? changeWorktrees(root)).get(slug)
  if (worktree && fs.existsSync(path.join(worktree, relative))) {
    return path.join(worktree, relative)
  }
  return path.join(root, relative)
}

/**
 * The content of <relPath> for <slug>'s change, or undefined when no source
 * carries it. See the module comment for the order the sources are tried in.
 */
export function readChangeFile(
  root: string,
  slug: string,
  relPath: ChangeRelPath,
  worktrees?: Map<string, string>,
): string | undefined {
  const worktree = (worktrees ?? changeWorktrees(root)).get(slug)
  if (worktree) {
    const file = path.join(worktree, relPath)
    if (fs.existsSync(file)) return fs.readFileSync(file, "utf8")
  }
  const fromBranch = showRef(root, slug, relPath)
  if (fromBranch !== undefined) return fromBranch
  const file = path.join(root, relPath)
  if (!fs.existsSync(file)) return undefined
  return fs.readFileSync(file, "utf8")
}

/**
 * Reads `loop/<slug>:<relPath>` without touching the working tree. Returns
 * undefined — never throws — when the branch, the path, or git itself is
 * unavailable, so callers can fall back to the working tree.
 *
 * Only `loop/` is tried, because this is the last-resort path: it runs when no
 * worktree holds the change's branch, and probing several prefixes here would
 * cost three `git show` spawns per change on every resolve. Prefix-agnostic
 * matching lives in `changeWorktrees`, which reads the branch out of
 * `git worktree list` rather than guessing it, and covers repos that use
 * `change/` or `skein/` — the common case, since such repos keep a worktree per
 * change.
 */
export function showRef(root: string, slug: string, relPath: ChangeRelPath): string | undefined {
  const git = trySpawn(root, ["show", `loop/${slug}:${relPath}`])
  if (git && git.exitCode === 0 && git.stdout.length > 0) return git.stdout
  return undefined
}

function trySpawn(
  cwd: string,
  args: string[],
): { exitCode: number; stdout: string } | undefined {
  try {
    const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
    return { exitCode: result.exitCode ?? -1, stdout: result.stdout.toString() }
  } catch {
    return undefined
  }
}

export * as BranchRead from "./branch-read"