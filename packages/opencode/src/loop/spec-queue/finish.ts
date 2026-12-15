// The finish gate: a pushed branch becomes a reviewed pull request, which is then
// merged or left for a person.
//
// The DRIVER decides and merges. A shell pattern cannot see the risk of a change,
// the state of its checks or which commit is at the head, so `gh pr merge` stays
// denied to the model. The merge names the exact head commit: if anything is
// pushed in between, the forge refuses it.
import type { Exec } from "./gates"
import { classifyRisk } from "./risk"

export interface FinishInput {
  branch: string
  defaultBranch: string
  /** Asked right before merging, because a repository can change while a run is going. */
  mayMerge: () => Promise<boolean>
  /** Pause before asking again whether checks have started. */
  wait?: (ms: number) => Promise<unknown>
}

export interface FinishOutcome {
  gate: "finish"
  passed: boolean
  merged: boolean
  /** what to fix, when not passed */
  output: string
  /** what happened, for the report, when passed */
  note: string
}

interface PullRequest {
  number: number
  state: string
  url: string
  mergeable: string
  headRefOid: string
  baseRefName: string
  body: string
}

/** Names that are safe to place in a shell command unquoted. */
const SAFE_REF = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/
const REVIEW_LINE = /^\s*Review:\s*\S/m
const NO_CHECKS = /no checks reported/i
/** Checks can take a moment to appear after a push. */
const CheckStartAttempts = 4
const CheckStartWaitMs = 15_000

const failed = (output: string): FinishOutcome => ({ gate: "finish", passed: false, merged: false, output, note: "" })
const done = (merged: boolean, note: string): FinishOutcome => ({ gate: "finish", passed: true, merged, output: "", note })

function parsePulls(text: string): PullRequest[] | undefined {
  try {
    const parsed = JSON.parse(text)
    return Array.isArray(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

export async function evaluateFinish(exec: Exec, input: FinishInput): Promise<FinishOutcome> {
  const { branch, defaultBranch } = input
  if (!SAFE_REF.test(branch) || !SAFE_REF.test(defaultBranch))
    return failed(`the branch name "${branch}" has characters that are not allowed here; rename the branch`)

  const head = await exec("git rev-parse HEAD")
  if (head.code !== 0) return failed(head.output)
  const sha = head.output.trim()

  const listed = await exec(
    `gh pr list --head ${branch} --state all --limit 20 --json number,state,url,mergeable,headRefOid,baseRefName,body`,
  )
  const pulls = listed.code === 0 ? parsePulls(listed.output) : undefined
  if (!pulls) return failed(`could not read the pull requests: ${listed.output}`)

  const merged = pulls.find((item) => item.state === "MERGED" && item.headRefOid === sha)
  if (merged) return done(true, `${merged.url} was already merged`)

  const pr = pulls.find((item) => item.state === "OPEN")
  if (!pr)
    return failed(
      `there is no open pull request for ${branch}. Open one with \`wt pr open\`, or \`gh pr create --body-file <file>\`.`,
    )
  if (pr.baseRefName !== defaultBranch)
    return failed(`${pr.url} targets ${pr.baseRefName}; it must target ${defaultBranch}`)
  if (!REVIEW_LINE.test(pr.body))
    return failed(`${pr.url} does not say who reviewed it. Review the diff, then add a line "Review: <who and what was checked>".`)
  if (pr.headRefOid !== sha)
    return failed(`${pr.url} is at ${pr.headRefOid}, which is not the branch's latest commit ${sha}. Push the branch.`)

  const fetched = await exec(`git fetch origin ${defaultBranch}`)
  if (fetched.code !== 0) return failed(`could not fetch ${defaultBranch}: ${fetched.output}`)
  // Other sessions merge while this one works, so tests that passed on an older
  // base say nothing about the result.
  const current = await exec(`git merge-base --is-ancestor origin/${defaultBranch} HEAD`)
  if (current.code !== 0 || pr.mergeable === "CONFLICTING")
    return failed(
      `${defaultBranch} has moved. Run \`git merge origin/${defaultBranch}\` on ${branch}, resolve any conflict, commit and push. Do not rebase.`,
    )

  const checks = await awaitChecks(exec, pr.number, input.wait ?? Bun.sleep)
  if (checks) return failed(`checks on ${pr.url} did not pass:\n${checks}`)

  const diff = await exec(`git diff --name-status origin/${defaultBranch}...HEAD`)
  const risk = classifyRisk(diff.code === 0 ? diff.output : "")
  if (risk.level === "high") return done(false, `${pr.url} waits for you: ${risk.reasons.join("; ")}`)
  if (!(await input.mayMerge())) return done(false, `${pr.url} waits for you: this run may not merge here`)

  const merge = await exec(`gh pr merge ${pr.number} --squash --match-head-commit ${sha}`)
  if (merge.code !== 0) return failed(`${pr.url} could not be merged: ${merge.output}`)
  return done(true, `merged ${pr.url}`)
}

/** Returns what went wrong, or undefined when the checks pass or there are none. */
async function awaitChecks(exec: Exec, number: number, wait: (ms: number) => Promise<unknown>) {
  for (let attempt = 1; ; attempt++) {
    const checks = await exec(`gh pr checks ${number} --watch --fail-fast`)
    if (checks.code === 0) return undefined
    if (!NO_CHECKS.test(checks.output)) return checks.output.trim() || "they did not finish in time"
    if (attempt >= CheckStartAttempts) return undefined
    const workflows = await exec("git ls-files .github/workflows")
    if (workflows.code === 0 && workflows.output.trim() === "") return undefined
    await wait(CheckStartWaitMs)
  }
}

export * as SpecQueueFinish from "./finish"
