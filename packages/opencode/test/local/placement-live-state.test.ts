import { afterAll, describe, expect, test } from "bun:test"
import { claim, hostCapacity, pick, residentModels } from "../../src/local/placement"
import type { Provider } from "../../src/provider/provider"
import { SessionRetry } from "../../src/session/retry"
import { SessionV1 } from "@opencode-ai/core/v1/session"

const servers: { stop: (force?: boolean) => void }[] = []
afterAll(() => servers.forEach((server) => server.stop(true)))

type Fake = {
  loaded?: string
  defaultModel?: string
  inFlight?: number
  busy?: boolean
  lastError?: string
}

function host(id: string, fake: Fake): Provider.Info {
  const models = ["warm", "cold"]
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname
      if (path === "/api/hardware")
        return Response.json({
          gpus: [],
          inference: { busy: false, in_flight: 0, slots_total: fake.loaded ? 1 : 0 },
          loaded_model: fake.loaded ? { id: fake.loaded } : undefined,
        })
      if (path === "/health")
        return Response.json({
          busy: fake.busy ?? (fake.inFlight ?? 0) > 0,
          in_flight: fake.inFlight ?? 0,
          models: Object.fromEntries(
            models.map((model) => [
              model,
              {
                state: model === fake.loaded ? "ready" : "stopped",
                ...(model === fake.lastError ? { last_error: { message: "failed to load" } } : {}),
              },
            ]),
          ),
        })
      if (path === "/api/config/info") return Response.json({ default_model: fake.defaultModel })
      if (path === "/api/fit")
        return Response.json({
          models: models.map((model) => ({ model, fit_level: "perfect", max_safe_ctx: 32_768 })),
        })
      return new Response("not found", { status: 404 })
    },
  })
  servers.push(server)
  return {
    id,
    options: { baseURL: `http://127.0.0.1:${server.port}/v1` },
    models: Object.fromEntries(models.map((m) => [m, { id: m, capabilities: { toolcall: true } }])),
  } as unknown as Provider.Info
}

const parent = { providerID: "parent" as never, modelID: "warm" as never }
// Placement only runs for a local parent, so the fleet always includes one.
const fleet = (...hosts: Provider.Info[]) =>
  Object.fromEntries([host("parent", { loaded: "warm", inFlight: 1 }), ...hosts].map((h) => [h.id, h]))
const reasonFor = (result: Awaited<ReturnType<typeof pick>>, id: string) =>
  result.kind === "failed" ? undefined : result.candidates.find((c) => c.providerID === id)?.reason

describe("placement uses the host's live state", () => {
  test("requests seen only by /health make a host busy", async () => {
    const result = await pick({ parent, providers: fleet(host("live-busy", { loaded: "warm", inFlight: 1 })) })
    expect(result.kind).toBe("none")
    expect(reasonFor(result, "live-busy")).toBe("busy")
  })

  test("a host another session is working on is not free between its turns", async () => {
    const result = await pick({
      parent,
      providers: fleet(host("live-held", { loaded: "warm" })),
      held: new Map([["live-held", "PR review"]]),
    })
    expect(result.kind).toBe("none")
    expect(reasonFor(result, "live-held")).toBe('busy: held by "PR review"')
  })

  test("only the resident model is used, never one that needs a load", async () => {
    const result = await pick({
      parent: { providerID: "parent" as never, modelID: "cold" as never },
      providers: fleet(host("live-resident", { loaded: "warm", defaultModel: "cold" })),
    })
    expect(result.kind).toBe("placed")
    if (result.kind !== "placed") return
    expect(result.placement.modelID as string).toBe("warm")
    result.release()
  })

  test("an empty host is left alone unless the caller names it", async () => {
    const providers = fleet(host("live-empty", { defaultModel: "cold" }))
    const auto = await pick({ parent, providers })
    expect(auto.kind).toBe("none")
    expect(reasonFor(auto, "live-empty")).toBe("no model loaded")

    const named = await pick({ parent, providers, target: "live-empty" })
    expect(named.kind).toBe("placed")
    if (named.kind !== "placed") return
    expect(named.placement.modelID as string).toBe("cold")
    named.release()
  })

  test("a model whose last start failed is not offered", async () => {
    const providers = fleet(host("live-broken", { defaultModel: "cold", lastError: "cold" }))
    expect((await pick({ parent, providers, target: "live-broken" })).kind).toBe("none")
  })

  test("two spawns at once cannot both take one slot", async () => {
    const providers = fleet(host("live-one", { loaded: "warm" }))
    const both = await Promise.all(
      [1, 2].map(() => claim({ parent: { ...parent, providerID: "live-one" as never }, providers })),
    )
    expect(both.map((c) => c.capacity).sort()).toEqual(["free", "no-slot"])
    both.forEach((c) => c.release?.())
  })

  test("a parent that keeps generating holds its own slot", async () => {
    const providers = fleet(host("live-parent", { loaded: "warm" }))
    const id = { ...parent, providerID: "live-parent" as never }
    expect((await claim({ parent: id, providers, held: 1 })).capacity).toBe("no-slot")
  })

  test("the roster says why a host cannot take a subagent", async () => {
    const only = [host("roster-empty", {}), host("roster-busy", { loaded: "warm", inFlight: 2 })]
    const hosts = await hostCapacity(Object.fromEntries(only.map((h) => [h.id, h])))
    expect(hosts.map((h) => [h.providerID, h.free, h.unavailable])).toEqual([
      ["roster-empty", 0, "no model loaded"],
      ["roster-busy", 0, "busy"],
    ])
  })
})

describe("a model that cannot start", () => {
  test("is not retried", () => {
    const error = new SessionV1.APIError({
      message: "Internal Server Error: unspecific error: [warm] last start attempt failed",
      statusCode: 500,
      isRetryable: true,
    }).toObject()
    expect(SessionRetry.retryable(error, "host")).toBeUndefined()
  })
})

describe("a host busy with another model", () => {
  test("is not retried", () => {
    const error = new SessionV1.APIError({
      message:
        'Service Unavailable: model "cold" could not be loaded after waiting 10s for [warm] to become available: timed out waiting for a busy model to become available',
      statusCode: 503,
      isRetryable: true,
    }).toObject()
    expect(SessionRetry.retryable(error, "host")).toBeUndefined()
  })
})

describe("resident models", () => {
  test("come from the host, not from what was remembered", async () => {
    expect(await residentModels(host("resident-host", { loaded: "warm" }))).toEqual(["warm"])
    expect(await residentModels(host("resident-none", {}))).toEqual([])
  })
})
