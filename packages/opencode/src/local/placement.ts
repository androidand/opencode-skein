import type { ModelV2 } from "@opencode-ai/core/model"
import type { ProviderV2 } from "@opencode-ai/core/provider"
import type { Provider } from "@/provider/provider"
import { createClient, createConfig } from "./llama-skein/gen/client"
import { LlamaSkeinClient } from "./llama-skein/gen/sdk.gen"
import type { FitReport, ModelFit, ResourceSnapshot } from "./llama-skein/gen/types.gen"

export type Placement = { providerID: ProviderV2.ID; modelID: ModelV2.ID }

// GPU utilization is windowed (~1s) by the drivers, so a host mid-generation
// reads high even between tokens. Loaded-but-idle models read ~0.
const GPU_BUSY_PCT = 30
// Hosts without GPU telemetry (some unified-memory Macs) fall back to CPU.
const CPU_BUSY_PCT = 75

// A burst of spawns probes faster than GPU load materializes on the target,
// so every probe in the burst sees the same "idle" host. Penalize (not
// exclude) hosts placed onto moments ago to spread the burst across the fleet.
const RECENT_PLACEMENT_WINDOW_MS = 20_000
const RECENT_PLACEMENT_PENALTY = 3_000
const recentPlacements = new Map<string, number>()

// Subagent prompts carry a large fixed overhead the caller's prompt text
// doesn't show: the agent's system prompt, tool schemas, and room to generate.
// Bias the context estimate up so we never route to a model that fits the
// visible instruction but not the real request.
const SUBAGENT_BASE_CTX = 8_192

// In-process, per-provider slot reservations. A burst of parallel Task spawns
// each probes before any of their requests lands, so the host's in_flight
// hasn't moved yet and every probe sees the same idle single slot. The
// reservation bridges that TOCTOU window: a pick increments it synchronously
// (no await between reading capacity and reserving), so a concurrent pick in
// the same tick sees the slot taken and routes elsewhere. Released when the
// subagent finishes; a TTL backstop prevents a leaked slot if a caller forgets
// (by then the provider's own in_flight reflects the running request anyway).
const RESERVATION_TTL_MS = 30 * 60_000
const reservations = new Map<string, number>()

function reservedFor(id: string): number {
  return reservations.get(id) ?? 0
}

function reserve(id: string): () => void {
  reservations.set(id, reservedFor(id) + 1)
  let released = false
  const doRelease = () => {
    if (released) return
    released = true
    reservations.set(id, Math.max(0, reservedFor(id) - 1))
  }
  const timer = setTimeout(doRelease, RESERVATION_TTL_MS)
  ;(timer as { unref?: () => void }).unref?.()
  return () => {
    clearTimeout(timer)
    doRelease()
  }
}

// Free serving slots on a host, accounting for reservations held by concurrent
// picks. Uses llama-skein's exact slot telemetry when present; older hosts
// without it fall back to a single slot inferred from busyness.
export function freeSlots(hw: ResourceSnapshot, reserved: number): number {
  const inf = hw.inference
  if (inf?.slots_total !== undefined && inf.slots_total > 0) {
    return inf.slots_total - (inf.in_flight ?? 0) - reserved
  }
  return (isBusy(hw) ? 0 : 1) - reserved
}

// Estimated context a subagent needs: the visible prompt plus the fixed
// system-prompt/tools/generation overhead. Used as a hard eligibility filter.
export function estimateRequiredCtx(promptText?: string): number {
  const promptTokens = promptText ? Math.ceil(promptText.length / 4) : 0
  return SUBAGENT_BASE_CTX + promptTokens
}

const FIT_RANK: Record<NonNullable<ModelFit["fit_level"]>, number> = {
  perfect: 4,
  good: 3,
  tight: 2,
  marginal: 1,
  no: 0,
  // VRAM couldn't be read — we can't tell if the model fits, so don't place on it.
  unknown: 0,
}

// A model placed hybrid GPU + system-RAM runs its expert layers out of host
// memory, and host bandwidth — not the GPU — then paces every token. Measured
// on gpuhost2: the same host serves a full-GPU model at 70 tok/s and a
// cpu-bound-hybrid one at 0.81 tok/s. Both report themselves ready, and a
// hybrid model earns a perfectly respectable fit_level ("tight" in that run),
// so without this it wins on residency alone (+100_000) and a subagent
// silently lands on a model ~90x slower.
//
// This is a penalty, not a filter: a model that only runs hybrid is the only
// way to run that model at all, so it stays selectable when nothing better is
// eligible. The penalty only has to outweigh the residency tier, so a loaded
// hybrid model never beats an unloaded GPU-resident one.
const HOST_PACED_PENALTY = 200_000

function isHostPaced(fit: ModelFit): boolean {
  const perf = fit.placement?.perf_class
  return perf === "cpu-bound-hybrid" || perf === "cpu-only"
}

function normalizeBaseURL(url: string): string {
  return url.replace(/\/+$/, "").replace(/\/v1$/, "")
}

export function baseURLOf(info: Provider.Info): string | undefined {
  const url = info.options?.["baseURL"]
  return typeof url === "string" && url.length > 0 ? url : undefined
}

function isBusy(hw: ResourceSnapshot): boolean {
  // Exact signal when the host reports it (llama-skein >= inference block):
  // every serving slot occupied means a new request queues, regardless of
  // what the utilization meters happen to read this instant.
  if (hw.inference?.busy !== undefined) return hw.inference.busy
  // Fallback for older hosts: windowed utilization, inferred.
  const gpuUtil = (hw.gpus ?? []).map((gpu) => gpu.utilization_pct ?? 0)
  if (gpuUtil.length > 0) return Math.max(...gpuUtil) >= GPU_BUSY_PCT
  return (hw.cpu?.util_avg_pct ?? 0) >= CPU_BUSY_PCT
}

export type Probe = {
  providerID: ProviderV2.ID
  hardware: ResourceSnapshot
  fit: FitReport
  /** The host's own configured default model (`GET /api/config/info`), if any. */
  defaultModel?: string
  /** Live `GET /health`; absent on hosts that do not serve it. */
  health?: Health
}

export interface Health {
  busy?: boolean
  in_flight?: number
  models?: Record<string, { state?: string; last_error?: unknown }>
}

async function fetchHealth(baseURL: string, signal: AbortSignal): Promise<Health | undefined> {
  return fetch(`${normalizeBaseURL(baseURL)}/health`, { signal })
    .then(async (res) => (res.ok ? ((await res.json()) as Health) : undefined))
    .catch(() => undefined)
}

/** Models a host has resident right now. */
export function loadedModels(input: { hardware: ResourceSnapshot; health?: Health }): string[] {
  const ready = Object.entries(input.health?.models ?? {}).flatMap(([id, model]) =>
    model.state === "ready" ? [id] : [],
  )
  const resident = input.hardware.loaded_model?.id
  return [...new Set(resident ? [resident, ...ready] : ready)]
}

/** The model a local host already has resident, asked live. */
export async function residentModels(info: Provider.Info, timeoutMs = 1_000): Promise<string[]> {
  const baseURL = baseURLOf(info)
  if (!baseURL || !isPrivateURL(baseURL)) return []
  const health = await fetchHealth(baseURL, AbortSignal.timeout(timeoutMs))
  return Object.entries(health?.models ?? {}).flatMap(([id, model]) => (model.state === "ready" ? [id] : []))
}

/** A model whose last start failed, and that has not come up since. */
function failedToStart(health: Health | undefined, modelID: string): boolean {
  const model = health?.models?.[modelID]
  return !!model?.last_error && model.state !== "ready"
}

/**
 * Serving slots free right now, from `/api/hardware` and `/health` together:
 * whichever reports more work wins.
 */
export function availableSlots(input: { hardware: ResourceSnapshot; health?: Health }, reserved: number): number {
  const inf = input.hardware.inference
  const inFlight = Math.max(inf?.in_flight ?? 0, input.health?.in_flight ?? 0)
  if (inf?.slots_total !== undefined && inf.slots_total > 0) return inf.slots_total - inFlight - reserved
  if (input.health?.busy || inFlight > 0) return -reserved
  return freeSlots(input.hardware, reserved)
}

async function probe(providerID: ProviderV2.ID, baseURL: string, signal: AbortSignal): Promise<Probe | null> {
  const llama = new LlamaSkeinClient({
    client: createClient(createConfig({ baseUrl: normalizeBaseURL(baseURL) })),
    key: `placement:${providerID}`,
  })
  const [hardware, fit, configInfo, health] = await Promise.all([
    llama
      .getHardware({ signal })
      .then((res) => res.data ?? null)
      .catch(() => null),
    llama
      .getFitReport({ signal })
      .then((res) => res.data ?? null)
      .catch(() => null),
    // Best-effort: an older host without this endpoint simply has no default
    // model preference, not a reason to skip placement on it.
    llama
      .getConfigInfo({ signal })
      .then((res) => res.data?.default_model ?? undefined)
      .catch(() => undefined),
    fetchHealth(baseURL, signal),
  ])
  // Both signals are required: hardware to judge busyness, fit to judge which
  // model can actually serve a subagent. A plain llama-swap host without the
  // llama-skein API yields nulls and is skipped — capacity we can't see is
  // capacity we don't schedule on.
  if (!hardware || !fit) return null
  return { providerID, hardware, fit, defaultModel: configInfo, health }
}

export function bestModel(input: {
  probe: Probe
  info: Provider.Info
  parentModelID: string
  requiredCtx: number
  /** The caller named this host, so loading its default onto an empty host is what they asked for. */
  named?: boolean
}): { modelID: ModelV2.ID; score: number; maxSafeCtx: number } | null {
  // Never swap, and never load on our own initiative: what is resident is what
  // runs. Loading a model evicts what someone else keeps warm, and a cold start
  // that fails leaves the subagent retrying against a dead server.
  const loaded = loadedModels(input.probe)
  const defaultID = input.probe.defaultModel
  const allowed = loaded.length > 0 ? loaded : input.named && defaultID ? [defaultID] : []
  let best: { modelID: ModelV2.ID; score: number; maxSafeCtx: number } | null = null
  for (const fit of input.probe.fit.models) {
    if (!allowed.includes(fit.model) || failedToStart(input.probe.health, fit.model)) continue
    const model = input.info.models[fit.model]
    if (!model) continue // not registered with opencode — can't be prompted
    if (!model.capabilities.toolcall) continue
    // Hard context filter. A model whose usable context (max_safe_ctx) can't
    // hold the subagent prompt will 413 or silently truncate it — never pick
    // it, regardless of how well it fits VRAM or how fast it is. This is the
    // fix for the "always picks gpuhost5" bias: a model pinned to a tiny ctx
    // (max_safe_ctx 0) still scored 'perfect' on VRAM fit and won every time.
    // Context adequacy is eligibility, not a score term.
    if (fit.max_safe_ctx <= 0 || fit.max_safe_ctx < input.requiredCtx) continue
    const rank = FIT_RANK[fit.fit_level] ?? 0
    if (rank === 0) continue
    const score =
      rank * 1_000 +
      // Among hosts, one already serving the parent's model is the closest match.
      (fit.model === input.parentModelID ? 5_000 : 0) +
      Math.min(fit.est_tokens_per_sec ?? 0, 500) -
      // Host-bandwidth-paced placements rank below every GPU-resident
      // candidate, residency tier included — see HOST_PACED_PENALTY.
      (isHostPaced(fit) ? HOST_PACED_PENALTY : 0)
    if (!best || score > best.score) best = { modelID: model.id, score, maxSafeCtx: fit.max_safe_ctx }
  }
  return best
}

export interface HostCapacity {
  providerID: string
  reachable: boolean
  slotsTotal?: number
  inFlight?: number
  reserved: number
  free: number
  loadedModel?: string
  /** Why a subagent cannot be auto-placed here; absent when it can. */
  unavailable?: string
}

/** Live slot picture of every local host, for the roster. Hardware probe only — no fit report. */
export async function hostCapacity(
  providers: Record<string, Provider.Info>,
  timeoutMs = 1_000,
): Promise<HostCapacity[]> {
  const local = Object.values(providers).flatMap((info) => {
    const baseURL = baseURLOf(info)
    return baseURL ? [{ info, baseURL }] : []
  })
  if (local.length === 0) return []
  const aborter = new AbortController()
  const timer = setTimeout(() => aborter.abort(), timeoutMs)
  try {
    const all = await Promise.all(
      local.map(async ({ info, baseURL }): Promise<HostCapacity> => {
        const reserved = reservedFor(info.id)
        const llama = new LlamaSkeinClient({
          client: createClient(createConfig({ baseUrl: normalizeBaseURL(baseURL) })),
          key: `capacity:${info.id}`,
        })
        const [hardware, health] = await Promise.all([
          llama
            .getHardware({ signal: aborter.signal })
            .then((res) => res.data ?? null)
            .catch(() => null),
          fetchHealth(baseURL, aborter.signal),
        ])
        if (!hardware) return { providerID: info.id, reachable: false, reserved, free: 0, unavailable: "unreachable" }
        const slotsTotal = hardware.inference?.slots_total
        const loaded = loadedModels({ hardware, health })[0]
        const slots = Math.max(0, availableSlots({ hardware, health }, reserved))
        const unavailable = !loaded ? "no model loaded" : slots === 0 ? "busy" : undefined
        return {
          providerID: info.id,
          reachable: true,
          // 0 means no model is running, not "zero slots" — an idle host.
          slotsTotal: slotsTotal && slotsTotal > 0 ? slotsTotal : undefined,
          inFlight: hardware.inference?.in_flight,
          reserved,
          free: unavailable ? 0 : slots,
          loadedModel: loaded,
          ...(unavailable ? { unavailable } : {}),
        }
      }),
    )
    // Any provider with a baseURL is probed (a cloud endpoint simply fails);
    // only a LAN/loopback address that fails is worth reporting as a host
    // that is down.
    return all.filter((host, i) => host.reachable || isPrivateURL(local[i].baseURL))
  } finally {
    clearTimeout(timer)
  }
}

export function isPrivateURL(url: string): boolean {
  let host: string
  try {
    host = new URL(url).hostname
  } catch {
    return false
  }
  if (host === "localhost" || host.endsWith(".local") || host === "::1") return true
  const m = host.match(/^(\d+)\.(\d+)\.\d+\.\d+$/)
  if (!m) return false
  const a = Number(m[1])
  const b = Number(m[2])
  return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
}

/**
 * Pick an idle local llama-skein provider for a subagent, so it runs in true
 * parallel instead of queueing behind the parent on the same (often
 * single-slot) llama.cpp server. Returns null when nothing better than
 * inheriting the parent's provider exists — callers must treat null as
 * "inherit", never as an error.
 *
 * The result separates `placement` (pure data, safe to embed in part/session
 * metadata) from `release` (the slot-reservation handle). They must never be
 * merged into one object: part metadata is structuredClone()d on every event
 * (Session.updatePart), and a function anywhere inside it throws
 * DataCloneError and kills the subagent spawn.
 */
/**
 * Whether the parent's own provider can absorb a subagent.
 *
 * `pick` returns a bare null for three different reasons — a cloud parent, no
 * local peers, and a failed probe — and the caller cannot tell them apart. It
 * therefore inherits in all three, which on a busy single-slot llama.cpp server
 * queues the subagent invisibly behind its own parent. That request never
 * returns and the session appears hung.
 *
 *   "free"    — inherit is safe (cloud parent, or a local parent with a slot)
 *   "no-slot" — the parent is local and has no free slot; inheriting would queue
 *   "unknown" — the parent is local but unprobeable; the caller decides
 *
 * "unknown" is deliberately not folded into "no-slot": a provider that simply
 * does not serve /api/hardware is not necessarily busy, and hard-failing those
 * would break working setups to fix a different bug.
 */
export type ParentCapacity = "free" | "no-slot" | "unknown"

/** Pure decision half of parentCapacity, split out so it is unit-testable. */
export function capacityFromProbe(result: Probe | undefined | null, reserved: number): ParentCapacity {
  if (!result) return "unknown"
  return availableSlots(result, reserved) > 0 ? "free" : "no-slot"
}

export async function parentCapacity(input: {
  parent: Placement
  providers: Record<string, Provider.Info>
  timeoutMs?: number
}): Promise<ParentCapacity> {
  return (await claim(input)).capacity
}

/**
 * Check a provider has room and take the slot in the same synchronous step, so
 * two spawns cannot both see it free.
 *
 * `held` is what this caller will use itself: a parent that keeps generating
 * while its subagent runs occupies a slot even between its own requests.
 */
export async function claim(input: {
  parent: Placement
  providers: Record<string, Provider.Info>
  held?: number
  timeoutMs?: number
}): Promise<{ capacity: ParentCapacity; release?: () => void; lastStartFailed?: boolean }> {
  const parentInfo = input.providers[input.parent.providerID]
  if (!parentInfo) return { capacity: "unknown" }
  const baseURL = baseURLOf(parentInfo)
  // A cloud parent has no slot model and no queue problem.
  if (!baseURL) return { capacity: "free" }

  const aborter = new AbortController()
  const timer = setTimeout(() => aborter.abort(), input.timeoutMs ?? 1_500)
  const result = await probe(parentInfo.id, baseURL, aborter.signal).finally(() => clearTimeout(timer))
  const capacity = capacityFromProbe(result, reservedFor(parentInfo.id) + (input.held ?? 0))
  return {
    capacity,
    ...(capacity === "free" ? { release: reserve(parentInfo.id) } : {}),
    ...(failedToStart(result?.health, input.parent.modelID) ? { lastStartFailed: true } : {}),
  }
}

/**
 * Whether placement should be attempted at all.
 *
 * Placement normally requires a LOCAL parent: a cloud parent has no queue
 * problem, and moving its subagents onto local weights unasked silently
 * downgrades a model the user deliberately chose. Two things count as asking —
 * an explicit target (this delegation, this host) and a role that declares
 * where it wants to run (every delegation to this role). Either one makes the
 * downgrade intended, which is the entire mechanism.
 */
export function shouldAttemptPlacement(input: {
  parentIsLocal: boolean
  target?: string
  prefer?: "inherit" | "local" | readonly string[]
}): boolean {
  if (input.target) return true
  // An empty list names nothing, so it authorizes nothing — otherwise a typo'd
  // `placement: []` would quietly move a cloud parent's subagents onto local
  // weights, which is the exact surprise the guard exists to prevent.
  const declared = input.prefer === "local" || (Array.isArray(input.prefer) && input.prefer.length > 0)
  if (declared) return true
  return input.parentIsLocal
}

/**
 * Score contribution for a role's preferred hosts.
 *
 * Ranking, never filtering — that is what makes a preference unable to fail a
 * run. A named host that is unreachable, busy, or gone simply scores 0 and the
 * other candidates remain eligible. Earlier in the list outranks later, and any
 * named host outranks any unnamed one.
 *
 * The step is deliberately BELOW `HOST_PACED_PENALTY` (200_000) and above
 * `RECENT_PLACEMENT_PENALTY` (3_000) and the free-VRAM term (~65). So naming a
 * host wins every ordinary tie, and still loses to "that host's only resident
 * model runs out of system RAM" — measured at 0.81 tok/s against 70 on the same
 * machine. Wanting work on a particular host is a preference; landing on a model
 * ~90x slower is not what anyone means by it.
 */
const HOST_PREFERENCE_STEP = 10_000

export function hostRankFor(prefer: "inherit" | "local" | readonly string[] | undefined, providerID: string): number {
  if (!Array.isArray(prefer)) return 0
  const index = prefer.indexOf(providerID)
  return index === -1 ? 0 : (prefer.length - index) * HOST_PREFERENCE_STEP
}

/**
 * Which live sessions are bound to which providers, for ownership scoring.
 * A host is "owned" when any listed session points at it; the model field
 * tells whether the bound session serves the model we would place or a
 * different one. Both fields are best-effort — a session's provider is its
 * configuration, not proof it is mid-request.
 */
export interface SessionOwnership {
  providerID: string
  modelID?: string
}

// A bound session serving the same model shares the slot but does not force
// a reload. A bound session on a different model would evict the resident
// weights and pay a multi-second swap cost both ways.
// Ownership dominates residency in the ranking: an unowned host always beats
// an owned one regardless of whether the model is resident. The penalties are
// larger than the maximum model-score spread (residency 100k + default 20k +
// parent 5k + speed ~500 = 125_500) so that any unowned candidate outranks any
// owned candidate, with residency re-establishing its tie-breaking role within
// the same ownership tier.
const OWNED_SAME_MODEL_PENALTY = 150_000
const OWNED_DIFFERENT_MODEL_PENALTY = 200_000

export function ownershipPenalty(input: {
  providerID: string
  ownership?: readonly SessionOwnership[]
  modelID?: string
}): number {
  const owner = input.ownership?.find((o) => o.providerID === input.providerID)
  if (!owner) return 0
  if (owner.modelID && input.modelID && owner.modelID !== input.modelID) return OWNED_DIFFERENT_MODEL_PENALTY
  return OWNED_SAME_MODEL_PENALTY
}

/**
 * Why an outcome rather than `| null`: placement diagnostics belong in the
 * Effect layer that calls this, not in here. `pick` stays plain so its slot
 * reservation stays synchronous (see below), and the caller does the logging.
 */
/**
 * A probed candidate host and how it scored, for explainability. `score` is
 * undefined when the host never answered its probe (null) — it lost on reach,
 * not on merit. `eligible` is false when it was filtered out (no free slot, or
 * no context-adequate model) so the caller can see why it was rejected.
 */
export interface CandidateScore {
  providerID: string
  score?: number
  eligible: boolean
  /** Why it was rejected. */
  reason?: string
  modelID?: string
  maxSafeCtx?: number
  /** Why this candidate was ranked this way, for explainability. */
  ownership?: "unowned" | "owned-same-model" | "owned-different-model"
}

export type PickOutcome =
  | {
      kind: "placed"
      placement: Placement
      release: () => void
      probed: number
      requiredCtx: number
      /** The chosen model's usable context as the host reports it right now (per-slot share). */
      maxSafeCtx: number
      /** Every candidate that was probed, with scores, so the decision is explainable. */
      candidates: CandidateScore[]
    }
  | { kind: "none"; probed: number; candidates: CandidateScore[] }
  | { kind: "failed"; error: string }

export async function pick(input: {
  parent: Placement
  providers: Record<string, Provider.Info>
  promptText?: string
  requiredCtx?: number
  timeoutMs?: number
  /** Explicitly requested provider id — restrict placement to this host only. */
  target?: string
  /**
   * The role's declared placement (`Agent.Info.placement`).
   *
   * Absent behaves as today. Present is the AUTHORIZATION the non-local-parent
   * guard below was missing: a cloud parent's subagents are not placed locally
   * unless the role has said that is what it wants, because doing it unasked
   * silently downgrades a model the user deliberately chose.
   *
   * A host list is a preference, never a requirement — see the ordering below.
   */
  prefer?: "inherit" | "local" | readonly string[]
  /**
   * Live sessions and the providers they are configured for. Used to rank
   * hosts that already have a bound session below unowned ones, and to penalize
   * hosts whose bound session serves a different model (which forces a swap).
   */
  ownership?: readonly SessionOwnership[]
  /**
   * Hosts another session is working on, by provider id, with its name. Such a
   * host reads idle between that session's turns but is not free.
   */
  held?: ReadonlyMap<string, string>
}): Promise<PickOutcome> {
  try {
    const requiredCtx = input.requiredCtx ?? estimateRequiredCtx(input.promptText)
    const parentInfo = input.providers[input.parent.providerID]
    // Only reroute when the parent itself runs locally: a cloud parent has no
    // queue problem, and silently downgrading it to a local model would be a
    // quality surprise. Two exemptions, both of them someone asking for it:
    // an explicit target (this delegation, this host), and a role that declares
    // where it wants to run (every delegation to this role). Without one of
    // those the guard stands, so nothing existing changes.
    if (
      !shouldAttemptPlacement({
        parentIsLocal: !!parentInfo && !!baseURLOf(parentInfo),
        target: input.target,
        prefer: input.prefer,
      })
    )
      return { kind: "none", probed: 0, candidates: [] }

    const candidates = Object.values(input.providers)
      .filter((info) => (input.target ? info.id === input.target : info.id !== input.parent.providerID))
      .flatMap((info) => {
        const baseURL = baseURLOf(info)
        return baseURL ? [{ info, baseURL }] : []
      })
    if (candidates.length === 0) return { kind: "none", probed: 0, candidates: [] }

    const aborter = new AbortController()
    const timer = setTimeout(() => aborter.abort(), input.timeoutMs ?? 1_500)
    const probes = await Promise.all(
      candidates.map((candidate) => probe(candidate.info.id, candidate.baseURL, aborter.signal)),
    ).finally(() => clearTimeout(timer))

    // A declared host list orders candidates; it does not filter them. Ranking
    // rather than filtering is what makes the preference unable to fail a run:
    // if every named host is unreachable or busy, the remaining candidates are
    // still there to be picked, and pick() falls through to inherit only when
    // genuinely nothing is eligible.
    //
    // Track every probed candidate's score alongside the best, so the caller
    // can log the decision and why each alternative lost (Phase 0, task 0.1).
    const scored: CandidateScore[] = []
    let best: { placement: Placement; score: number; maxSafeCtx: number } | null = null
    for (let i = 0; i < candidates.length; i++) {
      const result = probes[i]
      const providerID = candidates[i].info.id
      // A host that never answered its probe lost on reach, not on merit —
      // record it with no score so the log shows the gap rather than a zero.
      if (!result) {
        scored.push({ providerID, eligible: false, reason: "unreachable" })
        continue
      }
      const holder = input.held?.get(providerID)
      if (holder !== undefined) {
        scored.push({ providerID, eligible: false, reason: `busy: held by "${holder}"` })
        continue
      }
      // Slot-aware eligibility: skip a host with no free serving slot, counting
      // reservations held by concurrent picks so two parallel subagents never
      // both book the same single-slot (--parallel 1) provider.
      if (availableSlots(result, reservedFor(result.providerID)) <= 0) {
        scored.push({ providerID, eligible: false, reason: "busy" })
        continue
      }
      const model = bestModel({
        probe: result,
        info: candidates[i].info,
        parentModelID: input.parent.modelID,
        requiredCtx,
        named: !!input.target,
      })
      if (!model) {
        scored.push({
          providerID,
          eligible: false,
          reason: loadedModels(result).length === 0 ? "no model loaded" : "the loaded model cannot take this task",
        })
        continue
      }
      const freeMb = result.fit.vram_free_mb ?? result.hardware.vram?.free_mb ?? 0
      const placedAt = recentPlacements.get(result.providerID)
      const recent = placedAt !== undefined && Date.now() - placedAt < RECENT_PLACEMENT_WINDOW_MS
      // hostRank dominates every other term when the role named hosts, so the
      // preference is honoured among ELIGIBLE candidates — eligibility (slot,
      // context, fit, allowlist) is still enforced above and a named host that
      // fails it simply never gets here.
      const ownership = input.ownership
      const ownershipPenalty_ = ownershipPenalty({ providerID: result.providerID, ownership, modelID: model.modelID })
      const ownershipLabel: "unowned" | "owned-same-model" | "owned-different-model" | undefined = !ownership
        ? undefined
        : (() => {
            const o = ownership.find((x) => x.providerID === result.providerID)
            if (!o) return "unowned" as const
            if (o.modelID && model.modelID && o.modelID !== model.modelID) return "owned-different-model" as const
            return "owned-same-model" as const
          })()
      const score =
        hostRankFor(input.prefer, result.providerID) +
        model.score +
        Math.min(freeMb, 65_536) / 1_000 -
        (recent ? RECENT_PLACEMENT_PENALTY : 0) -
        ownershipPenalty_
      scored.push({ providerID, score, eligible: true, modelID: model.modelID, maxSafeCtx: model.maxSafeCtx, ownership: ownershipLabel })
      if (!best || score > best.score) {
        best = { placement: { providerID: result.providerID, modelID: model.modelID }, score, maxSafeCtx: model.maxSafeCtx }
      }
    }

    if (best) {
      // Reserve synchronously, before any await, so a concurrent pick in the
      // same tick sees the slot taken. Held until the caller releases (or the
      // TTL backstop fires).
      const release = reserve(best.placement.providerID)
      recentPlacements.set(best.placement.providerID, Date.now())
      return {
        kind: "placed",
        placement: best.placement,
        release,
        probed: candidates.length,
        requiredCtx,
        maxSafeCtx: best.maxSafeCtx,
        candidates: scored,
      }
    }
    return { kind: "none", probed: candidates.length, candidates: scored }
  } catch (err) {
    // Placement is an optimization; a failure here must never break the spawn.
    return { kind: "failed", error: String(err) }
  }
}

export * as LocalPlacement from "./placement"
