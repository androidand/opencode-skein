// How risky is a finished change? Read from `git diff --name-status`, never from
// what the agent says about its own work. High means a person decides; low means
// the driver may merge once the checks pass.
//
// One small pure function on purpose: a better classifier can replace it without
// touching the gate that calls it.

export interface Risk {
  level: "low" | "high"
  /** why, in words a person can act on */
  reasons: string[]
}

/** More deleted files than this is a removal someone should look at. */
export const MaxDeletions = 10

const Sensitive: ReadonlyArray<[label: string, pattern: RegExp]> = [
  // `auth` as a word or a camelCase part, so `author.ts` is not authentication.
  ["authentication or permissions", /(^|[/._-])auth(?!or)|Auth(?!or)|oauth|login|session-?token|permission|rbac/],
  ["secrets or credentials", /secret|credential|(^|\/)\.env|\.pem$|\.key$/i],
  ["database migration", /migrations?\/|\.sql$|schema\.prisma$/i],
  ["CI or repository automation", /^\.github\/|^\.gitlab-ci|^\.husky\//],
  ["deployment or infrastructure", /(^|\/)(Dockerfile|docker-compose|compose\.ya?ml)|deploy|terraform|\.tf$|(^|\/)(k8s|helm)\//i],
]

const ENTRY = /^([ACDMRTUXB])\d*\t(.+)$/

export function classifyRisk(nameStatus: string): Risk {
  const lines = nameStatus.split("\n").filter((line) => line.trim() !== "")
  const entries = lines.map((line) => line.match(ENTRY))
  // Not being able to read the change is not evidence that it is harmless.
  if (entries.length === 0 || entries.some((entry) => !entry))
    return { level: "high", reasons: ["the changed files could not be read"] }

  const files = entries.map((entry) => ({ status: entry![1], paths: entry![2].split("\t") }))
  const reasons = Sensitive.flatMap(([label, pattern]) => {
    const hit = files.flatMap((file) => file.paths).find((file) => pattern.test(file))
    return hit ? [`${label}: ${hit}`] : []
  })
  const deleted = files.filter((file) => file.status === "D").length
  if (deleted > MaxDeletions) reasons.push(`${deleted} files deleted`)
  return { level: reasons.length > 0 ? "high" : "low", reasons }
}

export * as SpecQueueRisk from "./risk"
