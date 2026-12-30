// The icon file of a repository (thread protocol spec 5.29), read in a
// checkout on this machine.
//
// - git lists the files, so only a tracked file counts: `git ls-files` at the
//   top of the work tree, with the safe config and no hook of the folder.
// - A file whose real path is outside the work tree is never read. A link to
//   another place in it counts only when git tracks that place too.
// - The file must be an SVG, a PNG or an ICO of at most `ICON_MAX_BYTES`.
import {
  ICON_MAX_BYTES,
  iconTypeOf,
  type IconType,
} from "@jrnxf/tiller/chat/protocol"
import { constants } from "node:fs"
import { open, realpath } from "node:fs/promises"
import { join, relative, sep } from "node:path"

import { git, gitFolders } from "../github/git"

// The file names of an icon, best first. An app keeps its favicon where its
// build reads it (web/public, site/src, crates/<name>/www), so the name ranks
// before the folder. Measured on the 14 repositories of the service on
// 2026-12-18: three fixed paths found one icon, this order finds seven. An SVG
// is sharp at each size, so each SVG ranks before a PNG or an ICO.
const iconNames: readonly RegExp[] = [
  /^favicon\.svg$/,
  /^(app-?)?icon\.svg$/,
  /^logo\.svg$/,
  /^favicon\.(png|ico)$/,
  /^(app-?)?icon\.(png|ico)$/,
  /^apple-touch-icon\.png$/,
  /^logo\.png$/,
]

/** The file types of an icon, as the last 4 bytes of a path. */
const iconEnds = new Set([".svg", ".png", ".ico"])

// Folders whose images are not the icon of the repository.
const skippedFolders = new Set([
  "node_modules",
  "vendor",
  "test",
  "tests",
  "__tests__",
  "fixtures",
  "snapshots",
  "__snapshots__",
  "examples",
])

/** The candidates that one read opens, best first. */
const MAX_READS = 10

export type RepositoryIcon = {
  /** The path in the repository, as git gives it. */
  path: string
  type: IconType
  bytes: Uint8Array
}

/**
 * The icon of the repository that holds `folder`, or null when it has none.
 * It throws when the folder is in no work tree or git fails: nobody then
 * knows whether there is an icon.
 */
export async function readIcon(folder: string): Promise<RepositoryIcon | null> {
  const folders = await gitFolders(folder)
  if (folders === null) throw new Error("The folder is in no git work tree.")
  const top = await realpath(folders.top)
  for (const path of rankIconPaths(await namedFiles(top)).slice(0, MAX_READS)) {
    const bytes = await readInside(top, path)
    const type = bytes === null ? null : iconTypeOf(bytes)
    if (bytes !== null && type !== null) return { path, type, bytes }
  }
  return null
}

/** The tracked files with the name of an icon. Git lists no file in a link. */
async function namedFiles(top: string): Promise<string[]> {
  const found: string[] = []
  // A path is bytes. Decoded with loss, one that is not UTF-8 could name
  // another file.
  const strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
  let rest: Uint8Array = new Uint8Array()
  const done = await git(top, ["ls-files", "-z", "--cached"], {
    onStdout(chunk) {
      const all = Buffer.concat([rest, chunk])
      let at = 0
      for (let nul = all.indexOf(0); nul !== -1; nul = all.indexOf(0, at)) {
        const raw = all.subarray(at, nul)
        at = nul + 1
        // Most files are no image, so they are never decoded.
        if (!iconEnds.has(raw.subarray(-4).toString("latin1").toLowerCase())) {
          continue
        }
        try {
          const path = strict.decode(raw)
          if (rankOf(path) !== null) found.push(path)
        } catch {
          // Not UTF-8: no candidate.
        }
      }
      rest = all.subarray(at)
    },
  })
  if (done.code !== 0) throw new Error("git cannot list the files.")
  return found
}

function rankOf(path: string): number | null {
  const parts = path.toLowerCase().split("/")
  const name = parts.at(-1) ?? ""
  const rank = iconNames.findIndex((pattern) => pattern.test(name))
  if (rank === -1) return null
  return parts.slice(0, -1).some((part) => skippedFolders.has(part))
    ? null
    : rank
}

/**
 * The icon files of a repository, best first: by the rank of the file name,
 * then the fewest folders, then the path. A file in a test or vendor folder
 * is left out.
 */
export function rankIconPaths(paths: readonly string[]): string[] {
  return paths
    .flatMap((path) => {
      const rank = rankOf(path)
      return rank === null
        ? []
        : [{ path, rank, depth: path.split("/").length }]
    })
    .toSorted(
      (a, b) =>
        a.rank - b.rank ||
        a.depth - b.depth ||
        (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
    )
    .map(({ path }) => path)
}

/**
 * The bytes of a tracked file of the work tree `top`, a real path. Null for a
 * file that is gone, too large or no plain file, and for a link that leaves
 * the tracked files.
 */
async function readInside(
  top: string,
  path: string,
): Promise<Uint8Array | null> {
  const real = await realpath(join(top, path)).catch(() => null)
  if (real === null || !real.startsWith(top.endsWith(sep) ? top : top + sep)) {
    return null
  }
  // A link in the path: the file that it names must be a tracked one.
  const target = relative(top, real)
  if (target !== path && !(await isTracked(top, target))) return null
  // No link at the end now, and no wait for the writer of a pipe.
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  const file = await open(real, flags).catch(() => null)
  if (file === null) return null
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size > ICON_MAX_BYTES) return null
    // One byte more than the limit, for a file that grows during the read.
    const bytes = new Uint8Array(ICON_MAX_BYTES + 1)
    let length = 0
    while (length < bytes.byteLength) {
      const { bytesRead } = await file.read(
        bytes,
        length,
        bytes.byteLength - length,
        length,
      )
      if (bytesRead === 0) break
      length += bytesRead
    }
    return length > ICON_MAX_BYTES ? null : bytes.slice(0, length)
  } catch {
    return null
  } finally {
    await file.close()
  }
}

async function isTracked(top: string, path: string): Promise<boolean> {
  const done = await git(top, [
    "--literal-pathspecs",
    "ls-files",
    "--error-unmatch",
    "--",
    path,
  ])
  return done.code === 0
}
