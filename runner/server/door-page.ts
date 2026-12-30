// The page at the door of the runner (no server spec 5.4): the production
// build of `web/`, for a browser with no credential too, because a person
// must see the pairing screen. The files are the public code of the build and
// hold nothing of this machine.
//
// The compiled runner carries the build as one archive, `web.tar`
// (`scripts/build-runner.ts`). A runner from source reads `web/dist`. The
// files stay in memory, about 2 MB in their Brotli form, and a request picks
// one by its exact name. So no path of a request ever reaches the disk.
import { existsSync } from "node:fs"
import { join, resolve } from "node:path"
import { promisify } from "node:util"
import { brotliCompress, brotliDecompress } from "node:zlib"

import { DIAGRAM_WORKER_POLICY, isDiagramWorker } from "../../desktop/contract"
import { PAGE_FROM_RUNNER, PAGE_SOURCE_META } from "../../shared/page/source"

const compress = promisify(brotliCompress)
const decompress = promisify(brotliDecompress)

/** The name of the archive in the compiled runner. */
export const WEB_ARCHIVE = "web.tar"

const WEB_DIST = resolve(import.meta.dir, "../../web/dist")

const INDEX = "index.html"

/**
 * The page layer file of the build. The page frame of a note loads it from an
 * opaque origin, which a `same-origin` resource policy would stop. It is
 * public code, as each other script is.
 */
const PAGE_LAYER = "page-layer.js"

/** The paths that never answer with the page: a wrong one must fail. */
const DATA_PATH = /^\/(?:v1|api|hooks)(?:\/|$)/

const HAS_EXTENSION = /\.[^/.]+$/

/**
 * The policy of the page. The page may read its own origin and each machine
 * that the owner added. `machineOriginSchema` keeps each of them one plain
 * origin.
 */
const policy = (machines: readonly string[]) =>
  [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    // A video of a message plays from an object URL.
    "media-src 'self' blob:",
    "font-src 'self'",
    ["connect-src 'self'", ...machines].join(" "),
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ")

const PERMISSIONS = "camera=(), microphone=(), geolocation=()"

type PageFile = {
  type: string
  bytes: Uint8Array<ArrayBuffer>
  brotli: boolean
}
type PageFiles = ReadonlyMap<string, PageFile>

/** Each file of the archive or of the folder, by its name in the build. */
async function readBuild(folder: string): Promise<Map<string, Blob> | null> {
  const archive = Bun.embeddedFiles.find(
    (file) => (file as Blob & { name?: string }).name === WEB_ARCHIVE,
  )
  if (archive !== undefined) {
    return new Bun.Archive(await archive.bytes()).files()
  }
  if (!existsSync(join(folder, INDEX))) return null
  const files = new Map<string, Blob>()
  for await (const name of new Bun.Glob("**/*").scan(folder)) {
    files.set(name, Bun.file(join(folder, name)))
  }
  return files
}

async function readPage(folder: string): Promise<PageFiles | null> {
  const build = await readBuild(folder)
  if (build === null) return null
  const files = new Map<string, PageFile>()
  for (const [path, blob] of build) {
    if (path.endsWith(".gz")) continue
    const brotli = path.endsWith(".br")
    const name = brotli ? path.slice(0, -".br".length) : path
    // The Brotli copy wins over the plain one.
    if (!brotli && build.has(`${name}.br`)) continue
    files.set(name, {
      type: Bun.file(name).type,
      bytes: await blob.bytes(),
      brotli,
    })
  }
  const index = files.get(INDEX)
  if (index === undefined) return null
  const html = new TextDecoder().decode(await plain(index))
  // The page knows by this tag that its origin is a runner, before its first
  // request.
  const marked = html.replace(
    "<head>",
    `<head><meta name="${PAGE_SOURCE_META}" content="${PAGE_FROM_RUNNER}" />`,
  )
  files.set(INDEX, { ...index, bytes: await compress(marked), brotli: true })
  return files
}

async function plain(file: PageFile): Promise<Uint8Array<ArrayBuffer>> {
  return file.brotli ? decompress(file.bytes) : file.bytes
}

/** Whether the client takes Brotli. Each browser does over HTTPS. */
function takesBrotli(header: string | null): boolean {
  return (header ?? "").split(",").some((part) => {
    const [name = "", ...params] = part.split(";").map((one) => one.trim())
    return (
      name.toLowerCase() === "br" &&
      !params.some((one) => /^q=0(?:\.0*)?$/i.test(one))
    )
  })
}

/**
 * The page and its files, or null for a request of another kind. It reads the
 * build once, at the first request. `machines`: the origins of the other
 * machines of the owner, which only the page itself gets.
 */
export function openDoorPage(
  machines: () => readonly string[],
  folder = WEB_DIST,
): (request: Request, url: URL) => Promise<Response | null> {
  let page: Promise<PageFiles | null> | null = null

  return async (request, url) => {
    if (request.method !== "GET" && request.method !== "HEAD") return null
    if (DATA_PATH.test(url.pathname)) return null
    page ??= readPage(folder)
    const files = await page.catch((error: unknown) => {
      page = null
      throw error
    })
    if (files === null) {
      // A runner from source with no build. The next request looks again.
      page = null
      return new Response("This runner has no web build.\n", { status: 404 })
    }
    // A path with an extension names a file. The page in place of a missing
    // script would hide the error.
    const named = HAS_EXTENSION.test(url.pathname)
    const name = named ? url.pathname.slice(1) : INDEX
    const file = files.get(name)
    if (file === undefined) return null
    const headers = new Headers({
      "content-security-policy": isDiagramWorker(name)
        ? DIAGRAM_WORKER_POLICY
        : policy(name === INDEX ? machines() : []),
      "permissions-policy": PERMISSIONS,
      "content-type": file.type,
      // Vite puts a hash of the content in each name under `assets/`.
      "cache-control": name.startsWith("assets/")
        ? "public, max-age=31536000, immutable"
        : "no-cache",
    })
    if (name === PAGE_LAYER) {
      headers.set("cross-origin-resource-policy", "cross-origin")
    }
    if (!file.brotli) return new Response(file.bytes, { headers })
    headers.set("vary", "accept-encoding")
    if (!takesBrotli(request.headers.get("accept-encoding"))) {
      return new Response(await plain(file), { headers })
    }
    headers.set("content-encoding", "br")
    return new Response(file.bytes, { headers })
  }
}
