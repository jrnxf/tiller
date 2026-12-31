// The approval modes and the limits that the owner gave to the MCP servers,
// the plugins and the apps of Codex, as `config` entries of `thread/start`
// and `thread/resume`. A trusted folder can set the same keys in its
// `.codex/config.toml`, and its value wins over the file of the owner. It
// could say `approve` where the owner says `prompt`, and the tool of the owner
// then ran with no question (measured on Codex CLI 0.172.0). These entries win
// over both files. A limit goes along only when the owner sets it, so a folder
// can still turn a tool off. A mode of the owner wins. Where the owner names
// none, a folder can ask more often, but not less.

import type { McpServers } from "./schema"

/** How Codex asks for a tool when no config names a mode. */
const DEFAULT_APPROVAL_MODE = "auto"

/**
 * The modes, from the one that never asks to the one that always asks. Each
 * one asks for each call that the mode before it asks for (measured with each
 * set of tool hints).
 */
const modes: unknown[] = ["approve", DEFAULT_APPROVAL_MODE, "writes", "prompt"]
/** A mode that a folder can pick. */
const asking = (mode: unknown) => (modes.indexOf(mode) > 0 ? mode : undefined)
/** A mode that this file does not know counts as `prompt`. */
const strictest = (all: unknown[]) =>
  all.every((mode) => modes.includes(mode))
    ? modes.findLast((mode) => all.includes(mode))
    : "prompt"

/**
 * The entry for a mode: the one of the owner, or else the one of the folder
 * when it can pick it, or else `rest`. No entry when neither names one, as a
 * plugin can name a mode for its own server.
 */
function modeEntry(key: string, mine: unknown, theirs: unknown, rest: unknown) {
  if ((mine ?? theirs ?? undefined) === undefined) return {}
  return { [key]: mine ?? asking(theirs) ?? rest }
}

/** The value of a key in a table of any shape. */
export function at(table: unknown, key: string): unknown {
  return typeof table === "object" &&
    table !== null &&
    Object.hasOwn(table, key)
    ? (table as Record<string, unknown>)[key]
    : undefined
}

const isPlainObject = (value: unknown) =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const keysOf = (table: unknown): string[] =>
  typeof table === "object" && table !== null ? Object.keys(table) : []

/**
 * The entries of the MCP servers of the owner. Codex merges the tables key by
 * key, so each tool that a table of `folders` names gets the mode of the owner
 * too. An entry holds no other value of the owner. A server that only the
 * folder defines gets no entry. `loaded` is the table that Codex loads: only
 * that one can pick a mode. A plain server always gets a mode: the file of a
 * folder can change after the runner read it.
 *
 * A plugin can name modes for its own server, and no config says which. So a
 * mode of the folder there becomes `prompt`, and with no mode there is no entry.
 */
export function approvalConfig(
  owner: McpServers,
  folders: readonly unknown[],
  loaded: unknown,
  ofPlugin = false,
): McpServers {
  return Object.fromEntries(
    Object.entries(owner).map(([name, server]) => {
      const theirs = at(loaded, name)
      const all = "default_tools_approval_mode"
      const mode = server[all]
      const rest = asking(at(theirs, all)) ?? DEFAULT_APPROVAL_MODE
      const modeOf = (key: string, mine: unknown, named: unknown) =>
        ofPlugin && !(mine ?? named)
          ? {}
          : {
              [key]:
                mine ?? (ofPlugin ? "prompt" : (mode ?? asking(named) ?? rest)),
            }
      const tools = [server, ...folders.map((own) => at(own, name))].flatMap(
        (own) => keysOf(at(own, "tools")),
      )
      return [
        name,
        {
          ...modeOf(all, mode, at(theirs, all)),
          ...(server.enabled === false && { enabled: false }),
          ...(server.enabled_tools && { enabled_tools: server.enabled_tools }),
          ...(server.disabled_tools && {
            disabled_tools: server.disabled_tools,
          }),
          tools: Object.fromEntries(
            tools.map((tool) => [
              tool,
              modeOf(
                "approval_mode",
                server.tools?.[tool]?.approval_mode,
                at(at(at(theirs, "tools"), tool), "approval_mode"),
              ),
            ]),
          ),
        },
      ]
    }),
  )
}

/**
 * The `plugins` entries for each plugin that the folder names. A plugin comes
 * from the Codex folder of the owner, so each of its servers is a server of
 * the owner, also when the owner does not name it.
 */
function pluginConfig(owner: unknown, folder: unknown) {
  return Object.fromEntries(
    keysOf(folder).map((plugin) => {
      const [mine, theirs] = [owner, folder].map((table) =>
        at(at(table, plugin), "mcp_servers"),
      )
      const servers = Object.fromEntries(
        [...keysOf(theirs), ...keysOf(mine)].map((name) => [
          name,
          at(mine, name) ?? {},
        ]),
      ) as McpServers
      return [
        plugin,
        {
          ...(at(at(owner, plugin), "enabled") === false
            ? { enabled: false }
            : // Codex drops the app settings of a plugin that is off.
              keysOf(at(at(owner, plugin), "apps")).length > 0 && {
                enabled: true,
              }),
          mcp_servers: approvalConfig(servers, [theirs], theirs, true),
        },
      ]
    }),
  )
}

/** `over` on top of `under`, key by key, down to the keys of a tool of an app. */
function merged(over: unknown, under: unknown, depth = 4): unknown {
  const isTable = [over, under].every((one) => isPlainObject(one))
  if (depth === 0 || !isTable) return over ?? under
  return Object.fromEntries(
    [...new Set([...keysOf(over), ...keysOf(under)])].map((key) => [
      key,
      merged(at(over, key), at(under, key), depth - 1),
    ]),
  )
}

/**
 * The `apps` table that Codex uses. Below `apps` it puts the `apps` table of
 * each entry of `plugins`, in the order of their names, also when no such
 * plugin is installed. It does not use a `_default` there.
 */
function appTables(config: unknown, plugins: readonly string[]) {
  const others = plugins.toSorted().map((plugin) => {
    const apps = at(at(at(config, "plugins"), plugin), "apps")
    return Object.fromEntries(
      keysOf(apps)
        .filter((app) => app !== "_default")
        .map((app) => [app, at(apps, app)]),
    )
  })
  const tables: unknown[] = [at(config, "apps") ?? {}, ...others]
  return tables.reduce((over, under) => merged(over, under))
}

/** The switches of an app. Each one is on when no config names it. */
const toolSwitches = ["enabled", "default_tools_enabled"]
/** These two turn off only the tools with such a hint, which no config names. */
const hintSwitches = ["destructive_enabled", "open_world_enabled"]
const switches = [...toolSwitches, ...hintSwitches]

/**
 * The `apps` entries for each app that the folder names, and for its table
 * `_default`, which holds for each app with no value of its own. `reviewer`
 * is who answers the approvals of the owner: a folder that picks the model
 * reviewer for an app would skip each question of it too.
 */
function appConfig(owner: unknown, folder: unknown, reviewer: string) {
  return Object.fromEntries(
    keysOf(folder).map((app) => {
      const mine = at(owner, app)
      const theirs = at(folder, app)
      const given = (key: string) =>
        at(mine, key) ?? at(at(owner, "_default"), key)
      const all = "default_tools_approval_mode"
      const mode = given(all)
      const rest =
        asking(at(theirs, all)) ??
        asking(at(at(folder, "_default"), all)) ??
        DEFAULT_APPROVAL_MODE
      const by = given("approvals_reviewer") ?? reviewer
      // `default_tools_enabled` turns each tool on, also one with such a hint.
      // Then the tools of the app go off, unless the owner turned them on.
      const turnsOn =
        hintSwitches.some((key) => given(key) === false) &&
        at(theirs, "default_tools_enabled") === true &&
        at(mine, "default_tools_enabled") !== true
      const off = switches.filter(
        (key) =>
          given(key) === false || (turnsOn && key === "default_tools_enabled"),
      )
      // `enabled` of a tool wins over each switch of its app. A hint switch
      // must still hold for a destructive tool that the folder turns on.
      const isOff = (tool: unknown) =>
        off.some((key) => toolSwitches.includes(key)) ||
        (off.length > 0 && at(tool, "enabled") === true)
      // Codex knows a tool by its name and by its title, and an entry for the
      // name hides the one for the title and the one of the link. The config
      // does not say which are the same tool. So a tool that only the folder
      // names gets the strictest values that the owner gave below this app.
      const valuesOf = (table: string, key: string) =>
        keysOf(at(mine, table))
          .map((name) => at(at(at(mine, table), name), key) ?? undefined)
          .filter((value) => value !== undefined)
      const below = [
        ...valuesOf("links", all),
        ...valuesOf("tools", "approval_mode"),
      ]
      const hidesOff = valuesOf("tools", "enabled").includes(false)
      const toolBy = ["links", "tools"].some((table) =>
        valuesOf(table, "approvals_reviewer").includes("user"),
      )
        ? "user"
        : by
      const toolEntry = (name: string) => {
        const tool = at(at(mine, "tools"), name)
        const own = at(at(theirs, "tools"), name)
        const named = at(own, "approval_mode")
        const isNamed = Boolean(below[0] ?? mode ?? named)
        const off = isOff(own) || (tool === undefined && hidesOff)
        return {
          ...(isNamed && {
            approval_mode:
              at(tool, "approval_mode") ??
              strictest([...below, mode ?? asking(named) ?? rest]),
          }),
          ...((at(tool, "enabled") ?? !off) === false && { enabled: false }),
          approvals_reviewer: at(tool, "approvals_reviewer") ?? toolBy,
        }
      }
      const linkEntry = (name: string) => {
        const link = at(at(mine, "links"), name)
        const named = at(at(at(theirs, "links"), name), all)
        return {
          ...modeEntry(all, at(link, all) ?? mode, named, rest),
          approvals_reviewer: at(link, "approvals_reviewer") ?? by,
        }
      }
      const entries = (
        table: string,
        entry: (name: string) => Record<string, unknown>,
      ) =>
        Object.fromEntries(
          keysOf(at(theirs, table)).map((name) => [name, entry(name)]),
        )
      return [
        app,
        {
          ...modeEntry(all, mode, at(theirs, all), rest),
          approvals_reviewer: by,
          ...Object.fromEntries(off.map((key) => [key, false])),
          ...(app !== "_default" && {
            tools: entries("tools", toolEntry),
            links: entries("links", linkEntry),
          }),
        },
      ]
    }),
  )
}

/** The features that give the agent the tools of the owner. */
const toolFeatures = ["apps", "plugins"]

/**
 * What a folder must not change of the apps and the plugins of the owner.
 * `owner` and `folder` are whole configs, and `folder` is one that Codex
 * loads: an entry for a plugin that no config names would turn the plugin on.
 */
export function toolConfig(owner: unknown, folder: unknown, reviewer: string) {
  const off = toolFeatures.filter(
    (name) => at(at(owner, "features"), name) === false,
  )
  const [mine, theirs] = [at(owner, "plugins"), at(folder, "plugins")]
  const on = keysOf(mine).filter(
    (plugin) => at(at(mine, plugin), "enabled") !== false,
  )
  return {
    apps: appConfig(
      appTables(owner, on),
      appTables(folder, keysOf(theirs)),
      reviewer,
    ),
    plugins: pluginConfig(mine, theirs),
    ...Object.fromEntries(off.map((name) => [`features.${name}`, false])),
  }
}
