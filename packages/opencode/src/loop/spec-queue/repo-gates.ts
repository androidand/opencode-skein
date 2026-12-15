// Which commands prove a change works in THIS repository.
//
// The user's global config cannot answer that: one global `go test ./...` fails
// every TypeScript repository, and three failures quarantine finished work. So the
// repository is asked first, through its own config and then through its files.
import fs from "fs"
import path from "path"
import { parse } from "jsonc-parser"

export interface RepoGates {
  cwd?: string
  test_command?: string
  verify_command?: string
  default_branch?: string
}

const ConfigFiles = ["opencode.json", "opencode.jsonc", ".opencode/opencode.json", ".opencode/opencode.jsonc"]

const read = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : undefined)

/** `experimental.queue_gate` from the repository's own config, or undefined. */
export function repoGateConfig(root: string): RepoGates | undefined {
  for (const name of ConfigFiles) {
    const text = read(path.join(root, name))
    if (text === undefined) continue
    const gate = parse(text, [], { allowTrailingComma: true })?.experimental?.queue_gate
    if (gate && typeof gate === "object") return gate
  }
  return undefined
}

const Lockfiles: ReadonlyArray<[file: string, runner: string]> = [
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
]

/** Commands the repository's files show. Empty when they show none. */
export function detectGateCommands(root: string): RepoGates {
  const manifest = read(path.join(root, "package.json"))
  if (manifest !== undefined) {
    const scripts: Record<string, unknown> = parse(manifest)?.scripts ?? {}
    const runner = Lockfiles.find(([file]) => fs.existsSync(path.join(root, file)))?.[1] ?? "npm"
    // A script that ends in `exit 1` refuses to run; it is not a test suite.
    const pick = (names: string[]) => {
      const name = names.find((item) => {
        const script = scripts[item]
        return typeof script === "string" && !/exit 1\s*$/.test(script)
      })
      return name ? `${runner} run ${name}` : undefined
    }
    const test = pick(["test"])
    const verify = pick(["check", "typecheck", "type-check", "lint"])
    return { ...(test ? { test_command: test } : {}), ...(verify ? { verify_command: verify } : {}) }
  }
  if (fs.existsSync(path.join(root, "go.mod"))) return { test_command: "go test ./...", verify_command: "go vet ./..." }
  if (fs.existsSync(path.join(root, "Cargo.toml"))) return { test_command: "cargo test", verify_command: "cargo check" }
  return {}
}

/**
 * The repository's answer, or undefined when it has none and the caller should
 * fall back. When it names only one command, that command is the whole answer:
 * borrowing the other from the global config is the mistake this module exists for.
 */
export function repoGates(root: string): RepoGates | undefined {
  const config = repoGateConfig(root)
  const found = { ...detectGateCommands(root), ...config }
  if (!found.test_command && !found.verify_command) return config
  return {
    ...found,
    test_command: found.test_command ?? found.verify_command,
    verify_command: found.verify_command ?? "true",
  }
}

export * as SpecQueueRepoGates from "./repo-gates"
