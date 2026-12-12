// A change's tasks.md is a property of its branch, and a branch is checked out
// in exactly one worktree. The queue assumed the change lives under the repo
// root it was started in, so a change worked in a linked worktree — the normal
// case in repos that mandate one worktree per change — was read from whatever
// branch the root happened to hold. That reports a stale "next task" and fails
// the implement gate against a file nobody is editing.
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import fs from "fs"
import { mkdtemp, rm } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { Process } from "../../src/util/process"
import { resolveQueue, cursor, queueFingerprint } from "@/loop/spec-queue/queue"
import { evaluateImplement } from "@/loop/spec-queue/gates"

const SLUG = "change-a"
const REL = `openspec/changes/${SLUG}/tasks.md`

async function git(cwd: string, ...args: string[]) {
  const out = await Process.text(["git", "-C", cwd, ...args], { nothrow: true, timeout: 10_000 })
  if (out.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${out.text}`)
}

function writeTasks(root: string, text: string) {
  fs.mkdirSync(join(root, "openspec/changes", SLUG), { recursive: true })
  fs.writeFileSync(join(root, REL), text)
}

describe("resolveQueue finds the worktree that holds a change's branch", () => {
  let root: string
  let worktree: string
  let n = 0

  beforeEach(async () => {
    n += 1
    root = await mkdtemp(join(tmpdir(), "queue-worktree-"))
    worktree = join(tmpdir(), `queue-worktree-wt-${process.pid}-${n}`)
    await git(root, "init", "-q", "-b", "dev")
    await git(root, "config", "user.email", "t@example.com")
    await git(root, "config", "user.name", "t")
    writeTasks(root, "- [ ] stale on dev\n")
    await git(root, "add", ".")
    await git(root, "commit", "-q", "-m", "dev")
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(worktree, { recursive: true, force: true })
  })

  async function branchInWorktree(branch: string, text: string) {
    await git(root, "worktree", "add", "-q", worktree, "-b", branch)
    writeTasks(worktree, text)
    await git(worktree, "add", ".")
    await git(worktree, "commit", "-q", "-m", "change a")
  }

  test("reads the change from its worktree, not the root checkout", async () => {
    await branchInWorktree("change/change-a", "- [ ] fresh in the worktree\n")

    const change = cursor(resolveQueue(root))
    // git reports worktree paths resolved, so /var arrives as /private/var on macOS.
    expect(fs.realpathSync(change!.directory)).toBe(
      fs.realpathSync(join(worktree, "openspec/changes", SLUG)),
    )
    expect(change?.tasks[0]?.text).toBe("fresh in the worktree")
  })

  test("the implement gate reads the worktree's tasks.md", async () => {
    await branchInWorktree("change/change-a", "- [ ] only in the worktree\n")

    const change = cursor(resolveQueue(root))
    expect(change).toBeDefined()
    const outcome = evaluateImplement(change!)
    expect(outcome.passed).toBe(false)
    expect(outcome.output).toContain("only in the worktree")
  })

  // The branch prefix is a per-repo convention, not a skein one: a single repo
  // can have change/, skein/ and loop/ checked out at once.
  for (const prefix of ["loop", "change", "skein"]) {
    test(`resolves a ${prefix}/ branch without knowing the prefix`, async () => {
      await branchInWorktree(`${prefix}/${SLUG}`, "- [ ] under any prefix\n")

      const change = cursor(resolveQueue(root))
      expect(change?.tasks[0]?.text).toBe("under any prefix")
    })
  }

  test("falls back to the root checkout when no worktree holds the branch", async () => {
    const change = cursor(resolveQueue(root))
    expect(change?.directory).toBe(join(root, "openspec/changes", SLUG))
    expect(change?.tasks[0]?.text).toBe("stale on dev")
  })

  // The fingerprint is polled every 250ms by idle-watch, so it stays free of git
  // and does not see worktree edits. That is the same blind spot as a change
  // that only exists on a branch, which idle-watch already covers by re-resolving
  // when the backoff expires. Resolving worktrees here would put a git spawn in
  // the poll loop; this test pins that decision so it is not "fixed" later.
  test("the fingerprint stays git-free and does not chase worktree edits", async () => {
    await branchInWorktree("change/change-a", "- [ ] fresh in the worktree\n")
    const before = queueFingerprint(root)

    writeTasks(worktree, "- [ ] edited in the worktree\n")
    expect(queueFingerprint(root)).toBe(before)
  })
})