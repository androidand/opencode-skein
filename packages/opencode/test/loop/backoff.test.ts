// The two waits a drained queue relies on. Neither can be proved by running a loop and waiting:
// the watch cap is 30 s of doubling and the idle cap is ten minutes, so the only honest check is
// the function that computes them, plus a mutation run showing each guard turns a test red.
//
// The idle reset is the one that was wrong. `consecutiveIdle` goes back to 0 when a peer message
// lands in the inbox, and indexing the stage table as `stages[0 - 1]` returns undefined — which
// falls through to the 10-minute cap. The case meant to hurry a run up produced its longest
// wait, and nothing observable said so: the loop slept, then surfaced the message.
import { describe, expect, test } from "bun:test"
import { idleDelayMs, nextWatchMs, WatchMaxMs, WatchMinMs } from "../../src/loop/loop"

describe("nextWatchMs", () => {
  test("a drained tick waits at least the watch minimum", () => {
    expect(nextWatchMs(0, 0)).toBe(WatchMinMs)
  })

  test("a loop's own interval is honoured for the first wait", () => {
    expect(nextWatchMs(0, 2)).toBe(2_000)
    expect(nextWatchMs(0, 30)).toBe(30_000)
  })

  test("each drained tick doubles the wait", () => {
    expect(nextWatchMs(1_000, 0)).toBe(2_000)
    expect(nextWatchMs(2_000, 0)).toBe(4_000)
  })

  test("doubling stops at the cap, and staying at the cap is stable", () => {
    expect(nextWatchMs(WatchMaxMs / 2, 0)).toBe(WatchMaxMs)
    expect(nextWatchMs(WatchMaxMs, 0)).toBe(WatchMaxMs)
    expect(nextWatchMs(WatchMaxMs * 4, 0)).toBe(WatchMaxMs)
  })

  test("finding work resets to the base, not to zero polling", () => {
    expect(nextWatchMs(0, 5)).toBe(5_000)
  })
})

describe("idleDelayMs", () => {
  test("a reset counter waits the shortest stage, not the cap", () => {
    expect(idleDelayMs(0)).toBe(30_000)
  })

  test("the first empty tick is 30 s and the second is 2 min", () => {
    expect(idleDelayMs(1)).toBe(30_000)
    expect(idleDelayMs(2)).toBe(120_000)
  })

  test("beyond the stage table the wait is capped, and never grows", () => {
    expect(idleDelayMs(3)).toBe(600_000)
    expect(idleDelayMs(4)).toBe(idleDelayMs(3))
    expect(idleDelayMs(50)).toBe(600_000)
  })

  test("a negative counter is treated as reset", () => {
    expect(idleDelayMs(-1)).toBe(30_000)
  })
})
