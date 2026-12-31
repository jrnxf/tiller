// The permissions that Codex asks for beyond its sandbox (more drivers spec,
// section 5.5). The shapes were measured on Codex CLI 0.172.0.
import { lstatSync, readlinkSync, realpathSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { z } from "zod"

import { lines, partsOf, type Field } from "../shown"

import type { TextPart } from "@jrnxf/tiller/chat/protocol"

// Strict on purpose: a key that the card does not know must not pass with it.
// Codex also has entries that deny a path or that match by a pattern, but its
// grant drops them with no word, so these do not fit.
const paths = z.array(z.string()).nullish()
const profile = z.strictObject({
  network: z.strictObject({ enabled: z.boolean().nullish() }).nullish(),
  fileSystem: z
    .strictObject({
      read: paths,
      write: paths,
      globScanMaxDepth: z.null().optional(),
      entries: z
        .array(
          z.strictObject({
            path: z.union([
              z.strictObject({ type: z.literal("path"), path: z.string() }),
              z.strictObject({
                type: z.literal("special"),
                value: z.strictObject({ kind: z.literal("root") }),
              }),
            ]),
            access: z.enum(["read", "write"]),
          }),
        )
        .nullish(),
    })
    .nullish(),
})

/** The label of the paths that an allow lets the agent write. */
export const WRITES = "Read and write"

/** More paths, or more text, than an owner can read on a card. */
const PATHS_MAX = 100
const TEXT_MAX = 8000
/** The most links that one path can follow, as Linux has it. */
const LINKS_MAX = 40

/** The path with each link followed, where the end of it can be missing. */
export function followed(path: string): string {
  const missing: string[] = []
  let head = resolve(path)
  let links = 0
  for (;;) {
    try {
      return join(realpathSync.native(head), ...missing)
    } catch {
      // A link whose target is missing still leads there.
      const target = linkOf(head)
      if (target !== null && links < LINKS_MAX) {
        links += 1
        head = resolve(dirname(head), target)
        continue
      }
      const up = dirname(head)
      if (up === head) return path
      missing.unshift(basename(head))
      head = up
    }
  }
}

function linkOf(path: string): string | null {
  try {
    return lstatSync(path).isSymbolicLink() ? readlinkSync(path) : null
  } catch {
    return null
  }
}

/** A path of the request. Codex gives access to the place that a link names. */
function placeOf(path: string): TextPart[] {
  const real = followed(path)
  return real === path
    ? partsOf(path)
    : [...partsOf(path), " (leads to ", ...partsOf(real), ")"]
}

/**
 * The rows of a card for all that the request asks for, or null when they
 * cannot show all of it.
 */
export function permissionFields(permissions: unknown): Field[] | null {
  const one = profile.safeParse(permissions)
  if (!one.success) return null
  const { network, fileSystem } = one.data
  const entries = fileSystem?.entries ?? []
  const asked = (access: "read" | "write") => {
    const listed = fileSystem?.[access] ?? []
    const own = entries.filter((entry) => entry.access === access)
    const named = own.flatMap(({ path }) =>
      path.type === "path" ? [path.path] : [],
    )
    return {
      all: own.some(({ path }) => path.type === "special"),
      // Codex sends most paths in both lists.
      paths: [...new Set([...listed, ...named])],
    }
  }
  const write = asked("write")
  const read = asked("read")
  const every = [...write.paths, ...read.paths]
  if (every.length > PATHS_MAX) return null
  if (every.some((path) => !path.startsWith("/"))) return null
  const row = (label: string, { all, paths: named }: typeof read): Field[] => {
    const value = lines([
      all ? ["Every file on this machine"] : null,
      ...named.map(placeOf),
    ])
    return value.length === 0 ? [] : [{ label, value }]
  }
  const fields = [
    // First, as a long list of paths would push it out of view.
    ...(network?.enabled === true
      ? [{ label: "Network", value: ["Any site or server"] }]
      : []),
    ...row(WRITES, write),
    ...row("Read", read),
  ]
  return JSON.stringify(fields).length > TEXT_MAX ? null : fields
}
