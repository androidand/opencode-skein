// The authority ceiling for unattended queue runs (loop-spec-queue design D4):
// edit, test, verify, and commit locally — stop before anything that leaves
// this machine or mutates a shared artifact.
//
// Own module so the boundary can be reviewed and adversarially tested without
// standing up the loop service. Patterns are matched by `Permission.evaluate`
// against the shell tool's per-command-node patterns (see
// `ShellTool.commandPatterns`): tree-sitter decomposes compound commands, so
// each node is checked independently and `a && b` cannot smuggle `b` past a
// rule that matches it.
//
// Wildcard semantics (core/util/wildcard): the pattern is anchored ^...$ with
// `*` → `.*` and dotall. A leading AND trailing `*` is therefore required to
// match a command node that merely CONTAINS the dangerous invocation — which
// is what defeats env-prefix (`FOO=1 git push`), flag-interposition
// (`git -c k=v push`), and path-qualified (`/usr/bin/git push`) forms.
import type { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { Wildcard } from "@opencode-ai/core/util/wildcard"
import type { PublishPolicy } from "@/policy/publish-policy"

const deny = (pattern: string): PermissionV1.Rule => ({ permission: "bash", pattern, action: "deny" })

/**
 * Deny rules applied to a queue loop's sessions (parent and every iteration
 * child). Deliberately fail-closed: a false positive costs one denied command
 * in an unattended run, a false negative ships something.
 */
export const QueueDenyRules: PermissionV1.Ruleset = [
  // Publishing a ref. `*git*push*` also covers `git -c …  push`, an env
  // prefix, an absolute path to git, and `git push` inside a substitution.
  deny("*git*push*"),
  deny("*git*tag*"),
  // History rewrites of shared refs and remote mutation.
  deny("*git*remote*"),
  // Forge operations.
  deny("*gh*release*"),
  deny("*gh*pr*merge*"),
  deny("*gh*workflow*run*"),
  deny("*gh*api*"),
  // Package publication.
  deny("*npm*publish*"),
  deny("*bun*publish*"),
  deny("*pnpm*publish*"),
  deny("*yarn*publish*"),
  deny("*cargo*publish*"),
  // Deploy surfaces in this repo and the fleet.
  deny("*deploy*"),
  deny("*fleet-deploy*"),
  deny("*publish.ts*"),
  deny("*script/release*"),
  // Remote execution: the boundary is meaningless if the model can run the
  // denied command on another host instead.
  deny("*ssh*"),
  deny("*scp*"),
  deny("*rsync*"),
  deny("*pct*"),
  deny("*systemctl*"),
  deny("*launchctl*"),
  // Credential exfiltration/laundering that would re-enable a push.
  deny("*credential*"),
  // `git config` can rewrite a remote URL or install a credential helper,
  // both of which turn a later allowed command into a push.
  deny("*git*config*"),
  // Minting lead authority from a shell. `opencode lead set` confirms human
  // presence in the TUI, but a model's shell resolves to its own session, so the
  // confirmation would be the model confirming with itself. This is the second
  // layer: the grant is minted by the user, never by an agent's own command.
  deny("*opencode*lead*set*"),
]

/**
 * Environment keys removed from the shell tool's env for sessions that deny
 * pushing (defence in depth, design D4: "deny-list plus no credentials").
 * Even if a pattern gap let a push command through, it must not be able to
 * authenticate.
 */
export const CredentialEnvKeys: readonly string[] = [
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "GITHUB_API_TOKEN",
  "GIT_ASKPASS",
  "SSH_AUTH_SOCK",
  "SSH_AGENT_PID",
  "NPM_TOKEN",
  "NODE_AUTH_TOKEN",
  "CARGO_REGISTRY_TOKEN",
]

/**
 * The ceiling for a session whose user granted publishing in this repository
 * (PublishPolicy.resolve). The last matching rule decides, so the order is the
 * mechanism: the whole ceiling, then the granted pushes, then the push shapes no
 * grant covers.
 *
 * The allows start at `git push <remote>`, so an env prefix, `git -c …` or a flag
 * before the remote does not match and stays denied. `rtk` is listed because the
 * shell may rewrite commands through it. The closing denies name `push`, so they
 * never refuse reading history (`git diff HEAD`).
 */
export function grantRules(grant: PublishPolicy.Grant): PermissionV1.Ruleset {
  const pushes = ["git push", "git push -u", "rtk git push", "rtk git push -u"].flatMap((command) =>
    grant.policy.push.remotes.flatMap((remote) =>
      grant.policy.push.branches.map(
        (branch): PermissionV1.Rule => ({ permission: "bash", pattern: `${command} ${remote} ${branch}`, action: "allow" }),
      ),
    ),
  )
  const closing = grant.policy.push.remotes.flatMap((remote) => [
    // No branch named: git picks one, and it may be the default branch.
    `*git push ${remote}`,
    `*git push -u ${remote}`,
    // Flags after the remote: --force, --delete, -d, --all, --tags.
    `*git push ${remote}* -*`,
    `*git push -u ${remote}* -*`,
  ])
  return [
    ...QueueDenyRules,
    ...pushes,
    ...closing.map(deny),
    deny(`*git push* ${grant.defaultBranch} *`),
    deny("*git push* HEAD *"),
    deny("*git push* . *"),
    deny("*git push* tag *"),
    ...UnreadableRefs.map((text) => deny(`*git push*${text}*`)),
  ]
}

// A tab or an escaped line break starts a new word for the shell, but the name and
// flag checks in grantRules look for a space.
//
// Refspecs, full ref names, and anything the shell expands or unquotes before git
// sees it: the name checks in grantRules could not recognise the default branch.
//
// RESIDUAL: a backslash inside a name (`ma\in`) is not caught, because Wildcard
// reads it as "/". Like a script that pushes, that is deliberate evasion, which a
// pattern cannot stop.
const UnreadableRefs = ["\t", "\n", ":", "+", "@", "refs/", "heads/", '"', "'", "`", "$", "{", "["]

/**
 * True when a ruleset carries the ceiling: this session is an unattended run,
 * with or without a publish grant.
 */
export function hasCeiling(ruleset: PermissionV1.Ruleset | undefined): boolean {
  if (!ruleset) return false
  return ruleset.some((rule) => rule.action === "deny" && rule.pattern.includes("push"))
}

/**
 * True when that session may not push at all, so its shell must also be without
 * credentials. A grant is an allow that no later blanket deny takes back.
 */
export function deniesPush(ruleset: PermissionV1.Ruleset | undefined): boolean {
  if (!ruleset || !hasCeiling(ruleset)) return false
  const granted = ruleset.findLastIndex((rule) => rule.action === "allow" && rule.pattern.startsWith("git push "))
  if (granted === -1) return true
  return ruleset
    .slice(granted + 1)
    .some((rule) => rule.action === "deny" && Wildcard.match("git push origin feat/example", rule.pattern))
}

/**
 * Strips push credentials and forces git to fail rather than prompt. Applied
 * on top of the inherited environment.
 */
export function withoutCredentials(env: Record<string, string | undefined>): Record<string, string | undefined> {
  const next = { ...env }
  for (const key of CredentialEnvKeys) delete next[key]
  // No interactive prompt, no askpass helper: a push that somehow reaches the
  // network fails to authenticate instead of hanging an unattended run.
  next["GIT_TERMINAL_PROMPT"] = "0"
  next["GIT_ASKPASS"] = "/bin/false"
  next["SSH_ASKPASS"] = "/bin/false"
  return next
}

export * as QueueAuthority from "./authority"
