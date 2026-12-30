// Which server commands the slash autocomplete offers. Skills wait for typed
// text so a large library does not bury the commands in a bare "/" list.
export function serverSlashCommands<T extends { name: string; source?: string }>(
  commands: readonly T[],
  query: string,
  taken: ReadonlySet<string>,
) {
  return commands.filter((item) => item.source !== "skill" || (query !== "" && !taken.has("/" + item.name)))
}
