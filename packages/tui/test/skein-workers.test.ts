import { describe, expect, test } from "bun:test"
import { parseWorkers, workersOnHost, workerName, registryPath } from "../src/local/skein-workers"

const registry = JSON.stringify([
  { id: "a", pid: 1, repo: "game", slug: "trees", host: "http://192.0.2.1:8080", model: "m" },
  { id: "b", pid: 2, repo: "game", slug: "gone", host: "http://192.0.2.1:8080", model: "m" },
  { id: "c", pid: 3, repo: "app", slug: "other", host: "http://192.0.2.2:8080", model: "m" },
])
const alive = (pid: number) => pid !== 2

describe("skein workers", () => {
  test("finds the live workers on a provider's host, ignoring the /v1 path", () => {
    const found = workersOnHost(parseWorkers(registry), "http://192.0.2.1:8080/v1", alive)
    expect(found.map((worker) => worker.id)).toEqual(["a"])
    expect(workerName(found[0]!)).toBe("game/trees")
  })

  test("treats a missing host or unreadable registry as no workers", () => {
    expect(workersOnHost(parseWorkers(registry), undefined, alive)).toEqual([])
    expect(parseWorkers("not json")).toEqual([])
    expect(parseWorkers('{"id":"a"}')).toEqual([])
  })

  test("looks where skein writes the registry", () => {
    expect(registryPath({ XDG_STATE_HOME: "/state" }, "/home/u")).toBe("/state/skein/workers/registry.json")
    expect(registryPath({}, "/home/u")).toBe("/home/u/.local/state/skein/workers/registry.json")
  })
})
