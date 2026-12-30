import { describe, expect, test } from "bun:test"
import { parseWorkers, workersOnHost, workerName, readWorkers } from "../src/local/skein-workers"

// The shape of `skein agents --json`.
const listing = JSON.stringify([
  { id: "a", repo: "game", slug: "trees", host: "http://192.0.2.1:8080", model: "m", attachable: true },
  { id: "c", repo: "app", slug: "other", host: "http://192.0.2.2:8080", model: "m", attachable: false },
])

describe("skein workers", () => {
  test("finds the workers on a provider's host, ignoring the /v1 path", () => {
    const found = workersOnHost(parseWorkers(listing), "http://192.0.2.1:8080/v1")
    expect(found.map((worker) => worker.id)).toEqual(["a"])
    expect(workerName(found[0]!)).toBe("game/trees")
  })

  test("treats a missing host or unreadable listing as no workers", () => {
    expect(workersOnHost(parseWorkers(listing), undefined)).toEqual([])
    expect(parseWorkers("not json")).toEqual([])
    expect(parseWorkers('{"id":"a"}')).toEqual([])
  })

  test("asks skein which workers are running", async () => {
    const asked: string[][] = []
    const found = await readWorkers(async (args) => {
      asked.push(args)
      return listing
    })
    expect(asked).toEqual([["agents", "--json"]])
    expect(found.map((worker) => worker.id)).toEqual(["a", "c"])
  })

  test("shows no workers when skein cannot be run", async () => {
    expect(await readWorkers(() => Promise.reject(new Error("no skein")))).toEqual([])
  })
})
