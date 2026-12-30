// The `app` scheme: the web build at app://app (desktop shell spec, section
// 5.3, items 2 and 7). This file imports no Electron, so a unit test runs it
// on a folder of its own.

import { readFile, stat } from "node:fs/promises"
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path"

import {
  DIAGRAM_WORKER_POLICY,
  isDiagramWorker,
  REMOTE_BRIDGE_PATH,
} from "../contract"

/** The scheme and the host of the app origin. */
export const APP_SCHEME = "app"
const APP_HOST = "app"

// The policy of each answer outside /runner/ and /remote/. `frame-src 'none'`
// still lets a `srcdoc` frame load (the agent HTML part): the hidden
// Electron check proves it. The window reads each machine through the app
// origin, so no other origin joins `connect-src` or `img-src`.
//
// `style-src` allows inline styles, as the door of a runner does, for the style
// attributes that Base UI and the positioning code set at run time. Scripts
// stay locked to 'self'.
//
// `frame-src 'none'` holds part of the page frame boundary (notes spec 5.5):
// the sandbox lets an agent page navigate its own frame, and this policy
// keeps the frame from leaving its `srcdoc` for an outside page, where no
// nonce policy applies.
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob:",
  // A video of a message plays from an object URL.
  "media-src 'self' blob:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-src 'none'",
  "frame-ancestors 'none'",
].join("; ")

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".map": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
}

/** What a path of the app origin names. */
export type Target =
  | { kind: "file"; path: string }
  | { kind: "index" }
  | { kind: "runner" }
  | { kind: "remote" }
  | { kind: "missing" }

function inside(dir: string, path: string): boolean {
  const rest = relative(dir, path)
  return (
    rest === "" ||
    (rest !== ".." && !rest.startsWith(`..${sep}`) && !isAbsolute(rest))
  )
}

/**
 * Reads the path of a request. It decodes the path first, then checks that
 * the file stays inside the build folder. A path that does not decode, holds
 * a NUL, or leaves the folder is missing.
 */
export async function targetOf(
  root: string,
  pathname: string,
): Promise<Target> {
  let path: string
  try {
    path = decodeURIComponent(pathname)
  } catch {
    return { kind: "missing" }
  }
  if (path.includes("\0") || path.includes("\\")) return { kind: "missing" }
  if (path === "/runner" || path.startsWith("/runner/"))
    return { kind: "runner" }
  if (isRemotePath(path)) return { kind: "remote" }

  const file = resolve(root, `.${path}`)
  if (!inside(root, file)) return { kind: "missing" }
  const found = await stat(file).catch(() => null)
  if (found?.isFile()) return { kind: "file", path: file }
  // A route of the web UI, such as /settings, names no file and has no
  // extension: the page loads, and the router shows the route.
  return extname(path) === "" ? { kind: "index" } : { kind: "missing" }
}

function headers(type: string, policy = CONTENT_SECURITY_POLICY): Headers {
  return new Headers({
    "Content-Type": type,
    "Content-Security-Policy": policy,
    "X-Content-Type-Options": "nosniff",
    // The build ships inside the app, so a stale file cannot outlive it.
    "Cache-Control": "no-cache",
  })
}

function notFound(): Response {
  return new Response("Not found", {
    status: 404,
    headers: headers("text/plain; charset=utf-8"),
  })
}

async function file(root: string, path: string): Promise<Response> {
  const type = TYPES[extname(path).toLowerCase()] ?? "application/octet-stream"
  const name = relative(root, path).split(sep).join("/")
  const policy = isDiagramWorker(name) ? DIAGRAM_WORKER_POLICY : undefined
  return new Response(await readFile(path), { headers: headers(type, policy) })
}

/** A decoded path under /remote/. */
function isRemotePath(path: string): boolean {
  return (
    path === REMOTE_BRIDGE_PATH || path.startsWith(`${REMOTE_BRIDGE_PATH}/`)
  )
}

/**
 * The handler of `protocol.handle('app', …)`. `root` is the web build
 * folder. `runner` takes the paths under `/runner/` and `remote` the paths
 * under `/remote/` (the bridges, bridge.ts).
 * With none, they answer 404.
 */
export function appScheme(
  root: string,
  runner?: (request: Request) => Promise<Response>,
  remote?: (request: Request) => Promise<Response>,
) {
  const base = resolve(root)
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    if (url.protocol !== `${APP_SCHEME}:` || url.host !== APP_HOST) {
      return notFound()
    }
    const target = await targetOf(base, url.pathname)
    switch (target.kind) {
      case "file":
        return file(base, target.path)
      case "index":
        return file(base, join(base, "index.html"))
      case "runner":
        return runner ? runner(request) : notFound()
      case "remote":
        return remote ? remote(request) : notFound()
      case "missing":
        return notFound()
    }
  }
}

/** True for a URL of the app origin (Node's URL gives `null` as its origin). */
export function isAppUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    return url.protocol === `${APP_SCHEME}:` && url.host === APP_HOST
  } catch {
    return false
  }
}

/** The decoded path of a URL of the app origin, or null for another URL. */
function appPathOf(raw: string): string | null {
  if (!isAppUrl(raw)) return null
  const { pathname } = new URL(raw)
  try {
    return decodeURIComponent(pathname)
  } catch {
    // A path that does not decode names no file and no bridge path.
    return pathname
  }
}

/** True for a URL of a runner: under app://app/runner/ or app://app/remote/. */
export function isRunnerUrl(raw: string): boolean {
  const path = appPathOf(raw)
  return (
    path !== null &&
    (path === "/runner" || path.startsWith("/runner/") || isRemotePath(path))
  )
}
