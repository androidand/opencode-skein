// Which skein workers are running on a model host, read from skein's registry on
// this machine. `skein attach` owns the server password and session lookup.
import { spawn } from "node:child_process"
import { readFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

export type SkeinWorker = { id: string; pid: number; repo: string; slug: string; host: string; model: string }

export function registryPath(env: Record<string, string | undefined> = process.env, home = os.homedir()) {
  return path.join(env.XDG_STATE_HOME || path.join(home, ".local", "state"), "skein", "workers", "registry.json")
}

export function parseWorkers(text: string): SkeinWorker[] {
  try {
    const parsed: unknown = JSON.parse(text)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (item): item is SkeinWorker =>
        typeof item?.id === "string" && typeof item.pid === "number" && typeof item.host === "string",
    )
  } catch {
    return []
  }
}

function origin(url: string) {
  return URL.canParse(url) ? new URL(url).host : undefined
}

function processAlive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

export function workersOnHost(workers: SkeinWorker[], baseURL: string | undefined, alive = processAlive) {
  const host = baseURL ? origin(baseURL) : undefined
  if (!host) return []
  return workers.filter((worker) => origin(worker.host) === host && alive(worker.pid))
}

export function workerName(worker: SkeinWorker) {
  return `${worker.repo}/${worker.slug}`
}

export async function readWorkers() {
  return parseWorkers(await readFile(registryPath(), "utf8").catch(() => ""))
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
