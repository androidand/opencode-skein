import { expect, mock, test } from "bun:test"
import path from "node:path"
import type { TuiPluginApi } from "@opencode-ai/plugin/tui"
import { createTestRenderer } from "@opentui/core/testing"
import { Effect } from "effect"
import { Global } from "@opencode-ai/core/global"
import { tmpdir } from "../fixture/fixture"
import { createTuiResolvedConfig } from "../fixture/tui-runtime"
import { createEventSource, createFetch, directory, json } from "../fixture/tui-sdk"

const model = (id: string, name: string) => ({
  id,
  name,
  providerID: "host-a",
  status: "active",
  release_date: "",
  cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
  limit: { context: 1000, output: 100 },
  capabilities: {},
  options: {},
  headers: {},
  variants: {},
})

const provider = {
  id: "host-a",
  name: "host-a",
  source: "config",
  env: [],
  options: {},
  models: { used: model("used", "Used Model"), unused: model("unused", "Unused Model") },
}

type Saved = { recent?: readonly unknown[]; favorite?: readonly unknown[] }

// Runs the real app against a stubbed server and a temporary state folder, opens the picker and hands back its rows.
async function withPicker(
  saved: Saved,
  fn: (picker: { rows: () => string[]; type: (text: string) => Promise<void> }) => Promise<void>,
) {
  await using tmp = await tmpdir()
  await Bun.write(path.join(tmp.path, "kv.json"), "{}")
  await Bun.write(path.join(tmp.path, "model.json"), JSON.stringify(saved))
  const setup = await createTestRenderer({ width: 120, height: 60, useThread: false })
  const core = await import("@opentui/core")
  mock.module("@opentui/core", () => ({ ...core, createCliRenderer: async () => setup.renderer }))
  const calls = createFetch((url) => {
    if (url.pathname === "/config/providers") return json({ providers: [provider], default: { "host-a": "unused" } })
  })
  let api: TuiPluginApi | undefined
  const started = Promise.withResolvers<void>()

  const rows = () =>
    setup
      .captureCharFrame()
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
  const waitFor = async (text: string) => {
    for (let i = 0; i < 300; i++) {
      await setup.renderOnce()
      if (rows().some((row) => row.includes(text))) return
      await Bun.sleep(10)
    }
    throw new Error(`"${text}" never appeared:\n${rows().join("\n")}`)
  }

  try {
    const { run } = await import("../../src/app")
    const task = Effect.runPromise(
      run({
        url: "http://test",
        directory,
        config: createTuiResolvedConfig({ plugin_enabled: {} }),
        fetch: calls.fetch,
        events: createEventSource().source,
        args: {},
        pluginHost: {
          async start(input) {
            api = input.api
            started.resolve()
          },
          async dispose() {},
        },
      }).pipe(Effect.provide(Global.layerWith({ state: tmp.path }))),
    )
    await started.promise
    api?.keymap.dispatchCommand("model.list")
    await waitFor("Select model")
    await waitFor("Unused Model")
    // The saved shortcuts load on their own, after the models.
    await waitFor(saved.recent ? "Recent" : "Favorites")
    await fn({
      rows,
      async type(text) {
        await setup.mockInput.typeText(text)
        await Bun.sleep(50)
        await setup.renderOnce()
      },
    })
    api?.keymap.dispatchCommand("app.exit")
    await task
  } finally {
    if (!setup.renderer.isDestroyed) setup.renderer.destroy()
    mock.restore()
  }
}

// Rows from a group header down to the next header or the end of the dialog.
function group(rows: string[], header: string) {
  const start = rows.findIndex((row) => row === header)
  if (start < 0) throw new Error(`no "${header}" group in:\n${rows.join("\n")}`)
  const rest = rows.slice(start + 1)
  const end = rest.findIndex((row) => !/ Model\b/.test(row))
  return end < 0 ? rest : rest.slice(0, end)
}

const used = { providerID: "host-a", modelID: "used" }

for (const [header, saved] of [
  ["Recent", { recent: [used] }],
  ["Favorites", { favorite: [used] }],
] as const) {
  test(`a model under ${header} stays in its provider's group`, async () => {
    await withPicker(saved, async ({ rows }) => {
      expect(group(rows(), header).join("\n")).toContain("Used Model")
      const own = group(rows(), "host-a").join("\n")
      expect(own).toContain("Unused Model")
      expect(own).toContain("Used Model")
    })
  })
}

test("a shortcut row without a fit verdict shows only the provider name", async () => {
  await withPicker({ recent: [used] }, async ({ rows }) => {
    const row = group(rows(), "Recent")[0]
    expect(row).toContain("Used Model host-a")
    expect(row).not.toContain("undefined")
  })
})

test("a search lists a recently used model once", async () => {
  await withPicker({ recent: [used] }, async ({ rows, type }) => {
    await type("Used")
    const matches = rows().filter((row) => /(^|\s)Used Model/.test(row))
    expect(matches).toHaveLength(1)
  })
})
