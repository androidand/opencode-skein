import { describe, expect, test } from "bun:test"
import { serverSlashCommands } from "../src/prompt/slash-commands"

const commands = [
  { name: "init", source: "command" as const },
  { name: "start", source: "skill" as const },
  { name: "new", source: "skill" as const },
]
const names = (query: string, taken: string[] = []) =>
  serverSlashCommands(commands, query, new Set(taken)).map((item) => item.name)

describe("serverSlashCommands", () => {
  test("offers skills once something is typed after the slash", () => {
    expect(names("sta")).toEqual(["init", "start", "new"])
  })

  test("leaves skills out of the bare slash list", () => {
    expect(names("")).toEqual(["init"])
  })

  test("drops a skill whose name a built-in already uses", () => {
    expect(names("n", ["/new"])).toEqual(["init", "start"])
  })
})
