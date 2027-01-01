// The names of the MCP servers of the Codex plugins of the owner (more drivers
// spec, issue 07). A server of the config hides the one of a plugin with the
// same name, and no card says so. Codex gives these names only in an answer
// that can call ChatGPT, so the runner reads the files of the plugins.

import { readdirSync } from "node:fs"
import { join } from "node:path"

import { at } from "./owner-limits"
import { readRegular } from "./read-regular"

/** The places of the manifest of a plugin, in its folder. */
const MANIFESTS = [
  "plugin.json",
  ".codex-plugin/plugin.json",
  ".claude-plugin/plugin.json",
  ".cursor-plugin/plugin.json",
]
/** The files of servers that a plugin has when its manifest names none. */
const SERVER_FILES = [".mcp.json", "mcp.json"]

const isMissing = (error: unknown) =>
  ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")

/** The entries of a folder, or none when it is a file or is not there. */
function entriesOf(folder: string): string[] {
  try {
    return readdirSync(folder).map((name) => join(folder, name))
  } catch (error) {
    if (isMissing(error)) return []
    throw error
  }
}

/** The table in a JSON file, or undefined when no file is there. */
function tableIn(path: string): object | undefined {
  let text: string | null
  try {
    text = readRegular(path)
  } catch (error) {
    if (isMissing(error)) return undefined
    throw error
  }
  const table: unknown = JSON.parse(text ?? "")
  if (typeof table !== "object" || table === null) {
    throw new Error("A file of a plugin holds no table.")
  }
  return table
}

/** The names in a table of servers, which can be below `mcpServers`. */
const namesIn = (table: object) => [
  ...Object.keys(table),
  ...Object.keys(at(table, "mcpServers") ?? {}),
]

/** The names of the servers of the plugin in `folder`. */
function serversOf(folder: string): string[] {
  const manifests = MANIFESTS.flatMap(
    (file) => tableIn(join(folder, file)) ?? [],
  )
  const named = manifests.map((manifest) => at(manifest, "mcpServers"))
  const files = named.filter((one) => typeof one === "string")
  return [
    ...named.flatMap((one) =>
      typeof one === "object" && one !== null ? namesIn(one) : [],
    ),
    ...[...SERVER_FILES, ...files].flatMap((file) =>
      namesIn(tableIn(join(folder, file)) ?? {}),
    ),
  ]
}

/**
 * The names of the servers of each plugin that is installed in `home`, the
 * folder of Codex, or null when a file there does not say. A plugin that is
 * off counts too, and so does each version of one (`<market>/<plugin>/
 * <version>`): the owner knows the name from it.
 */
export function pluginServers(home: string): ReadonlySet<string> | null {
  try {
    const versions = entriesOf(join(home, "plugins", "cache"))
      .flatMap(entriesOf)
      .flatMap(entriesOf)
    return new Set(versions.flatMap(serversOf))
  } catch {
    return null
  }
}
