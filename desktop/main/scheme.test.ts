// The `app` scheme on a build folder of its own. A gap in the path check
// lets the page read any file of the Mac that the app can read.

import { afterAll, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { appScheme, targetOf } from "./scheme"

const dir = await mkdtemp(join(tmpdir(), "app-scheme-"))
const root = join(dir, "dist")
await mkdir(join(root, "assets"), { recursive: true })
await writeFile(
  join(root, "index.html"),
  "<!doctype html><title>tiller</title>",
)
await writeFile(join(root, "assets", "app.js"), "export {}")
// A file beside the build folder that no path may reach.
await writeFile(join(dir, "secret.txt"), "secret")

afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

test("a path that decodes outside the build folder, or does not decode, is missing", async () => {
  for (const path of [
    "/..%2fsecret.txt",
    "/%2e%2e/secret.txt",
    "/%2e%2e%2f%2e%2e%2fsecret.txt",
    "/assets/..%2f..%2fsecret.txt",
    "/..%5csecret.txt",
    "/app.js%00.html",
    "/%E0%A4%A",
  ]) {
    expect(await targetOf(root, path)).toEqual({ kind: "missing" })
  }
})

test("the scheme serves a file, the page for a route, and 404 for the rest", async () => {
  const handle = appScheme(root)
  const get = (path: string) => handle(new Request(`app://app${path}`))

  const page = await get("/settings")
  expect(page.status).toBe(200)
  expect(await page.text()).toContain("<title>tiller</title>")
  expect(page.headers.get("Content-Security-Policy")).toContain(
    "script-src 'self'",
  )

  const script = await get("/assets/app.js")
  expect(script.status).toBe(200)
  expect(script.headers.get("Content-Type")).toStartWith("text/javascript")

  expect((await get("/missing.js")).status).toBe(404)
  expect((await get("/runner/threads")).status).toBe(404)

  const other = await handle(new Request("app://other/index.html"))
  expect(other.status).toBe(404)
})
