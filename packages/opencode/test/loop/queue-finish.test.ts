import { afterEach, describe, expect, test } from "bun:test"
import fs from "fs"
import os from "os"
import path from "path"
import { Effect } from "effect"
import { Permission } from "@/permission"
import { PublishPolicy } from "@/policy/publish-policy"
import { grantRules, deniesPush, hasCeiling, QueueDenyRules } from "@/loop/spec-queue/authority"
import { buildBrief } from "@/loop/spec-queue/brief"
import { changeWorktrees } from "@/loop/spec-queue/branch-read"
import { classifyRisk } from "@/loop/spec-queue/risk"
import { TurnErrorLimit, turnErrorDelayMs } from "@/loop/loop"
import { detectGateCommands, repoGateConfig, repoGates } from "@/loop/spec-queue/repo-gates"
import { evaluateFinish } from "@/loop/spec-queue/finish"
import { evaluateCommit, type Exec } from "@/loop/spec-queue/gates"

const made: string[] = []
afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function tmp(files: Record<string, string> = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "queue-finish-")))
  made.push(dir)
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
    fs.writeFileSync(path.join(dir, name), text)
  }
  return dir
}

const shell =
  (cwd: string): Exec =>
  async (command) => {
    const result = await Bun.$`bash -c ${command}`.cwd(cwd).quiet().nothrow()
    return { code: result.exitCode, output: result.stdout.toString() + result.stderr.toString() }
  }

async function repo(files: Record<string, string> = {}) {
  const dir = tmp({ "README.md": "x", ...files })
  const sh = shell(dir)
  await sh("git init -q -b main && git config user.email t@t.t && git config user.name t && git add -A && git commit -q -m init")
  await sh("git update-ref refs/remotes/origin/main HEAD")
  return { dir, sh }
}

const forge = (input: { private?: boolean; personal?: boolean; down?: boolean; file?: string; url?: string }) => ({
  readFile: () => Effect.succeed(input.file),
  defaultBranch: Effect.succeed("main"),
  remoteUrl: () => Effect.succeed(input.url ?? "git@github.com:someone/app.git"),
  visibility: () => Effect.succeed(input.private ? "private" : "public"),
  ownedPrivately: () =>
    input.down ? Effect.fail(new Error("offline")) : Effect.succeed(Boolean(input.private && input.personal)),
})
const resolve = (input: Parameters<typeof forge>[0]) =>
  Effect.runPromise(PublishPolicy.resolve({ directory: "/repo", deps: forge(input) }))

describe("who gets publish authority", () => {
  test("a personal private repository does, without a policy file", async () => {
    expect((await resolve({ private: true, personal: true }))?.kind).toBe("private")
  })

  test("a public, organization, unreachable or unrecognised repository does not", async () => {
    expect(await resolve({ private: false, personal: true })).toBeUndefined()
    expect(await resolve({ private: true, personal: false })).toBeUndefined()
    expect(await resolve({ private: true, personal: true, down: true })).toBeUndefined()
    expect(await resolve({ private: true, personal: true, url: "/srv/git/app.git" })).toBeUndefined()
  })

  test("a policy file that is refused does not fall back to the private grant", async () => {
    expect(await resolve({ private: true, personal: true, file: "version: 1\nneverList: []\n" })).toBeUndefined()
  })
})

describe("what the grant allows", async () => {
  const grant = (await resolve({ private: true, personal: true }))!
  const rules = grantRules(grant)
  const action = (command: string) => Permission.evaluate("bash", command, rules).action

  test("pushing the change's branch, also through rtk", () => {
    for (const command of [
      "git push origin feat/thing",
      "git push -u origin feat/thing",
      "rtk git push origin feat/thing",
      "rtk git push -u origin feat/12-thing",
    ])
      expect({ command, action: action(command) }).toEqual({ command, action: "allow" })
  })

  test("nothing on the never-list, in either spelling", () => {
    for (const git of ["git", "rtk git"])
      for (const command of [
        `${git} push origin main`,
        `${git} push -u origin main`,
        `${git} push origin feat/x main`,
        `${git} push origin feat/x:main`,
        `${git} push origin +feat/x`,
        `${git} push origin HEAD`,
        `${git} push --force origin feat/x`,
        `${git} push -f origin feat/x`,
        `${git} push origin feat/x --force-with-lease`,
        `${git} push origin --delete feat/x`,
        `${git} push upstream feat/x`,
        `${git} push origin`,
        `${git} push -u origin`,
        `${git} push origin -d feat/x`,
        `${git} push origin --all`,
        `${git} push origin heads/main`,
        `${git} push origin refs/heads/main`,
        `${git} push origin "main"`,
        `${git} push origin $(cat branch)`,
        `${git} push origin tag v1`,
        `${git} push -u origin feat/x --force`,
        // The shell separates words at a tab and joins an escaped line break.
        `${git} push origin feat/x\tmain`,
        `${git} push origin feat/x\tHEAD`,
        `${git} push origin feat/x\t--force`,
        `${git} push -u origin feat/x\t-f`,
        `${git} push origin feat/x\t--delete\tfeat/y`,
        `${git} push origin feat/x \\\nmain`,
        `${git} tag v1`,
        `${git} remote add x y`,
      ])
        expect({ command, action: action(command) }).toEqual({ command, action: "deny" })
    for (const command of ["gh pr merge 3 --squash", "gh release create v1", "gh api x", "ssh host", "opencode lead set"])
      expect({ command, action: action(command) }).toEqual({ command, action: "deny" })
  })

  test("the closing denies do not refuse reading history", () => {
    for (const command of ["git diff HEAD", "git diff HEAD -- src", 'rg "items.push(" src', "rm -f out.txt", "git log main ..", "rg thing . "])
      expect({ command, denied: action(command) === "deny" }).toEqual({ command, denied: false })
  })

  test("a granted session keeps its credentials and is still recognised as unattended", () => {
    expect(hasCeiling(rules)).toBe(true)
    expect(deniesPush(rules)).toBe(false)
    expect(deniesPush(QueueDenyRules)).toBe(true)
    // A blanket deny placed after the allow wins, so the credentials go.
    expect(deniesPush([...rules, ...QueueDenyRules])).toBe(true)
  })
})

describe("gate commands fit the repository", () => {
  test("package scripts run with the repository's package manager", () => {
    const dir = tmp({
      "package.json": JSON.stringify({ scripts: { test: "vitest run", check: "biome check" } }),
      "pnpm-lock.yaml": "",
    })
    expect(detectGateCommands(dir)).toEqual({ test_command: "pnpm run test", verify_command: "pnpm run check" })
  })

  test("a script that only refuses to run is not a test command", () => {
    const dir = tmp({ "package.json": JSON.stringify({ scripts: { test: "echo no && exit 1" } }) })
    expect(detectGateCommands(dir)).toEqual({})
  })

  test("a Go module, and a repository that says nothing", () => {
    expect(detectGateCommands(tmp({ "go.mod": "module x" })).test_command).toBe("go test ./...")
    expect(detectGateCommands(tmp())).toEqual({})
  })

  test("the repository's own config is read, with comments", () => {
    const dir = tmp({ "opencode.jsonc": '{ // why\n "experimental": { "queue_gate": { "test_command": "make t" } } }' })
    expect(repoGateConfig(dir)?.test_command).toBe("make t")
    expect(repoGateConfig(tmp())).toBeUndefined()
  })
})

describe("the repository's answer is whole", () => {
  test("a missing half is never borrowed from the global config", () => {
    const only = (scripts: object) => repoGates(tmp({ "package.json": JSON.stringify({ scripts }) }))
    expect(only({ test: "vitest" })).toEqual({ test_command: "npm run test", verify_command: "true" })
    expect(only({ check: "biome" })).toEqual({ test_command: "npm run check", verify_command: "npm run check" })
    expect(only({})).toBeUndefined()
  })
})

test("the wait after a failed turn grows and is capped, and the limit lasts a night", () => {
  expect([1, 2, 3].map((n) => turnErrorDelayMs(n, 2))).toEqual([2_000, 4_000, 8_000])
  const total = Array.from({ length: TurnErrorLimit - 1 }, (_, i) => turnErrorDelayMs(i + 1, 2)).reduce((a, b) => a + b)
  expect(turnErrorDelayMs(50, 2)).toBe(600_000)
  expect(total).toBeGreaterThan(7 * 3_600_000)
})

describe("risk comes from what changed", () => {
  const high = (files: string) => classifyRisk(files).level === "high"
  test("sensitive paths are high", () => {
    for (const file of [
      "src/auth/login.ts",
      "src/AdultAuth.ts",
      "db/migrations/001.sql",
      ".github/workflows/ci.yml",
      "Dockerfile",
      "apps/api/Dockerfile",
      "compose.yaml",
      "src/permissions.ts",
      "src/secret-store.ts",
    ])
      expect({ file, high: high(`M\t${file}`) }).toEqual({ file, high: true })
  })
  test("a rename out of a sensitive path is high", () => expect(high("R100\tsrc/auth/a.ts\tsrc/b.ts")).toBe(true))
  test("ordinary work is low", () => {
    for (const file of ["src/author.ts", "src/scene/Counting.tsx", "README.md", "package.json"])
      expect({ file, high: high(`M\t${file}`) }).toEqual({ file, high: false })
  })
  test("many deletions are high", () =>
    expect(high(Array.from({ length: 20 }, (_, i) => `D\tsrc/${i}.ts`).join("\n"))).toBe(true))
  test("an empty or unreadable diff is high", () => {
    expect(high("")).toBe(true)
    expect(high("fatal: bad revision")).toBe(true)
  })
})

describe("the finish gate", () => {
  const SHA = "a".repeat(40)
  const pr = (over: Record<string, unknown> = {}) => ({
    number: 7,
    state: "OPEN",
    url: "https://example.com/pr/7",
    mergeable: "MERGEABLE",
    headRefOid: SHA,
    baseRefName: "main",
    body: "What changed\n\nReview: self, read the whole diff",
    ...over,
  })
  const run = async (input: {
    pr?: Record<string, unknown>
    files?: string
    checks?: { code: number; output: string }
    merge?: boolean
    mergeCode?: number
    behind?: boolean
    workflows?: boolean
  }) => {
    let waits = 0
    const ran: string[] = []
    const exec: Exec = async (command) => {
      ran.push(command)
      if (command === "git rev-parse HEAD") return { code: 0, output: SHA }
      if (command.startsWith("git fetch")) return { code: 0, output: "" }
      if (command.startsWith("git merge-base")) return { code: input.behind ? 1 : 0, output: "" }
      if (command.startsWith("git ls-files")) return { code: 0, output: input.workflows ? ".github/workflows/ci.yml" : "" }
      if (command.startsWith("git diff")) return { code: 0, output: input.files ?? "M\tsrc/a.ts" }
      if (command.startsWith("gh pr list")) return { code: 0, output: JSON.stringify(input.pr ? [input.pr] : []) }
      if (command.startsWith("gh pr checks")) return input.checks ?? { code: 0, output: "" }
      if (command.startsWith("gh pr merge")) return { code: input.mergeCode ?? 0, output: "merge said no" }
      throw new Error(`unexpected command: ${command}`)
    }
    const result = await evaluateFinish(exec, { branch: "feat/thing", defaultBranch: "main", mayMerge: async () => input.merge ?? true, wait: async () => void waits++ })
    return { result, waits, merged: ran.filter((command) => command.startsWith("gh pr merge")) }
  }

  test("low risk with passing checks is merged at the exact head", async () => {
    const { result, merged } = await run({ pr: pr() })
    expect(result).toMatchObject({ passed: true, merged: true })
    expect(merged).toEqual([`gh pr merge 7 --squash --match-head-commit ${SHA}`])
  })

  test("a repository without checks can merge", async () => {
    expect((await run({ pr: pr(), checks: { code: 1, output: "no checks reported on the 'x' branch" } })).merged).toHaveLength(1)
  })

  test("with workflows in the repository it waits for checks to start before it decides there are none", async () => {
    const { merged, waits } = await run({ pr: pr(), workflows: true, checks: { code: 1, output: "no checks reported" } })
    expect(waits).toBe(3)
    expect(merged).toHaveLength(1)
  })

  test("high risk with a failing check goes back to be fixed, not to the user", async () => {
    const { result } = await run({ pr: pr(), files: "M\tsrc/auth/x.ts", checks: { code: 1, output: "unit fail" } })
    expect(result.passed).toBe(false)
  })

  test("high risk is left open and still passes, so the run moves on", async () => {
    const { result, merged } = await run({ pr: pr(), files: "M\tsrc/auth/x.ts" })
    expect(result).toMatchObject({ passed: true, merged: false })
    expect(result.note).toContain("src/auth/x.ts")
    expect(merged).toEqual([])
  })

  test("without merge authority the pull request is left open", async () => {
    const { result, merged } = await run({ pr: pr(), merge: false })
    expect(result).toMatchObject({ passed: true, merged: false })
    expect(merged).toEqual([])
  })

  test.each([
    ["no pull request", {}, "wt pr open"],
    ["no review line", { pr: pr({ body: "x" }) }, "Review:"],
    ["an older head", { pr: pr({ headRefOid: "b".repeat(40) }) }, "not the branch's latest"],
    ["a conflict", { pr: pr({ mergeable: "CONFLICTING" }) }, "git merge origin/main"],
    ["a default branch that moved on", { pr: pr(), behind: true }, "git merge origin/main"],
    ["checks that did not finish", { pr: pr(), checks: { code: 143, output: "" } }, "did not finish"],
    ["a closed pull request", { pr: pr({ state: "CLOSED" }) }, "wt pr open"],
    ["another base branch", { pr: pr({ baseRefName: "feat/other" }) }, "feat/other"],
    ["a failing check", { pr: pr(), checks: { code: 1, output: "unit fail" } }, "unit fail"],
  ] as const)("%s does not merge, and says what to do", async (_, input, text) => {
    const { result, merged } = await run(input as never)
    expect(result.passed).toBe(false)
    expect(result.output).toContain(text)
    expect(merged).toEqual([])
  })

  test("a refused merge is a failure, not a success", async () => {
    expect((await run({ pr: pr(), mergeCode: 1 })).result).toMatchObject({ passed: false, output: expect.stringContaining("merge said no") })
  })

  test("an already merged pull request passes without merging again", async () => {
    const { result, merged } = await run({ pr: pr({ state: "MERGED" }) })
    expect(result).toMatchObject({ passed: true, merged: true })
    expect(merged).toEqual([])
  })

  test("a branch name that could change the command is refused", async () => {
    const exec: Exec = async () => {
      throw new Error("ran a command")
    }
    const result = await evaluateFinish(exec, { branch: "x;rm -rf y", defaultBranch: "main", mayMerge: async () => true })
    expect(result.passed).toBe(false)
  })
})

describe("the commit gate with an ignored openspec", () => {
  const change = (dir: string) => ({ slug: "thing", directory: path.join(dir, "openspec/changes/thing"), tasks: [] }) as never
  const options = { testCommand: "", verifyCommand: "", defaultBranch: "main" }

  test("commits ahead pass, none do not", async () => {
    const { dir, sh } = await repo({ ".gitignore": "/openspec\n" })
    fs.mkdirSync(path.join(dir, "openspec/changes/thing"), { recursive: true })
    await sh("git checkout -q -b feat/thing")
    expect((await evaluateCommit(sh, change(dir), options)).passed).toBe(false)
    await sh("echo y > a.ts && git add a.ts && git commit -q -m work")
    expect((await evaluateCommit(sh, change(dir), options)).passed).toBe(true)
  })

  test("a symlinked openspec, as wt creates, passes too", async () => {
    const shared = tmp({ "changes/thing/tasks.md": "" })
    const { dir, sh } = await repo({ ".gitignore": "/openspec\n" })
    fs.symlinkSync(shared, path.join(dir, "openspec"))
    await sh("git checkout -q -b feat/thing && echo y > a.ts && git add a.ts && git commit -q -m work")
    expect((await evaluateCommit(sh, change(dir), options)).passed).toBe(true)
  })

  test("a tracked openspec still needs a commit that touches the change", async () => {
    const { dir, sh } = await repo({ "openspec/README.md": "x" })
    await sh("git checkout -q -b feat/thing && echo y > a.ts && git add a.ts && git commit -q -m work")
    expect((await evaluateCommit(sh, change(dir), options)).passed).toBe(false)
  })
})

test("a worktree on an issue-numbered branch is found by slug", async () => {
  const { dir, sh } = await repo()
  const linked = `${dir}-wt`
  made.push(linked)
  await sh(`git worktree add -q -b feat/12-thing ${linked}`)
  expect(changeWorktrees(dir).get("thing")).toBe(linked)
  expect(changeWorktrees(dir).get("12-thing")).toBe(linked)
})

describe("the brief says what the session may do", () => {
  const dir = tmp()
  const brief = (over: object) =>
    buildBrief({ root: dir, change: { slug: "thing", directory: dir, tasks: [] } as never, gate: "implement", idlePeers: [], ...over })

  test("without a grant nothing changes", () => {
    expect(brief({})).toContain("Do not push, tag, publish,")
    expect(brief({ gate: "commit" })).toContain("never push")
  })
  test("with a grant no gate forbids pushing", () => {
    for (const gate of ["implement", "test", "verify", "commit", "finish"])
      expect(brief({ gate, granted: true })).not.toMatch(/(do not|never) push/i)
    expect(brief({ granted: true })).toContain("wt start thing")
    expect(brief({ gate: "finish", granted: true })).toContain("Review:")
  })
})
