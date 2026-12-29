import { describe, expect, test } from "bun:test"
import { writeFileSync } from "fs"
import path from "path"
import { Effect } from "effect"
import { Config } from "../../src/config/config"
import { applyDiscovery, MANAGED_MARKER, type DiscoveredService } from "../../src/local/sync"
import { tmpdir } from "../fixture/fixture"

const discovered: DiscoveredService = {
  name: "gpuhost1",
  host: "192.0.2.126",
  baseURL: "http://192.0.2.126:8080/v1",
  source: "mdns",
}

async function writes(configDir: string) {
  const calls: unknown[] = []
  const config = {
    getGlobalRaw: () => Effect.succeed({ provider: {} }),
    updateGlobal: (value: unknown) => Effect.sync(() => void calls.push(value)),
  } as unknown as Config.Interface
  await Effect.runPromise(applyDiscovery([discovered], configDir).pipe(Effect.provideService(Config.Service, config)))
  return calls
}

describe("applyDiscovery", () => {
  test("writes a discovered provider to the global config", async () => {
    await using dir = await tmpdir()
    expect(await writes(dir.path)).toHaveLength(1)
  })

  test("never writes when the config directory is marked as managed", async () => {
    await using dir = await tmpdir()
    writeFileSync(path.join(dir.path, MANAGED_MARKER), "")
    expect(await writes(dir.path)).toHaveLength(0)
  })
})
