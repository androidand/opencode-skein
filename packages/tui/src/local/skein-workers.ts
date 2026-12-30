// Which skein workers are running on a model host, as `skein agents --json` lists
// them. `skein attach` owns the server password and session lookup.
import { execFile, spawn } from "node:child_process"
import { promisify } from "node:util"

export type SkeinWorker = {
  id: string
  repo: string
  slug: string
  host: string
  model: string
  attachable: boolean
}

export function parseWorkers(text: string): SkeinWorker[] {
  try {
    const parsed: unknown = JSON.parse(text)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is SkeinWorker => typeof item?.id === "string" && typeof item.host === "string")
  } catch {
    return []
  }
}

function origin(url: string) {
  return URL.canParse(url) ? new URL(url).host : undefined
}

export function workersOnHost(workers: SkeinWorker[], baseURL: string | undefined) {
  const host = baseURL ? origin(baseURL) : undefined
  if (!host) return []
  return workers.filter((worker) => origin(worker.host) === host)
}

export function workerName(worker: SkeinWorker) {
  return `${worker.repo}/${worker.slug}`
}

async function runSkein(args: string[]) {
  const { stdout } = await promisify(execFile)("skein", args, { timeout: 10_000 })
  return stdout
}

export async function readWorkers(run: (args: string[]) => Promise<string> = runSkein) {
  return parseWorkers(await run(["agents", "--json"]).catch(() => ""))
}

/** Hands the terminal to `skein attach` until the user leaves the worker's session. */
export async function attachWorker(
  id: string,
  renderer: {
    suspend(): void
    resume(): void
    requestRender(): void
    currentRenderBuffer: { clear(): void }
  },
) {
  renderer.suspend()
  renderer.currentRenderBuffer.clear()
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn("skein", ["attach", id], { stdio: "inherit" })
      child.on("error", reject)
      child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`skein attach exited with code ${code}`))))
    })
  } finally {
    renderer.currentRenderBuffer.clear()
    renderer.resume()
    renderer.requestRender()
  }
}
