// The web build that the browser tests serve, `web/dist`. Each global setup
// asks for it before its server starts.
import { readdir, stat } from "node:fs/promises"
import { join } from "node:path"

const root = join(import.meta.dir, "../..")
const dist = join(root, "web/dist")

async function newestMtime(path: string): Promise<number> {
  const info = await stat(path)
  if (!info.isDirectory()) return info.mtimeMs
  let newest = info.mtimeMs
  for (const name of await readdir(path)) {
    newest = Math.max(newest, await newestMtime(join(path, name)))
  }
  return newest
}

// What the build reads outside `web/`: the shared code, the packages and their
// patches.
const outside = [
  "chat",
  "platform",
  "shared",
  "desktop/contract.ts",
  "package.json",
  "bun.lock",
  "patches",
]

// The tests serve the build as it is. A missing or older build is built
// again once, so a test never runs against an old UI.
export async function ensureBuild(): Promise<void> {
  const built = await stat(join(dist, "index.html")).then(
    (info) => info.mtimeMs,
    () => 0,
  )
  const own = (await readdir(join(root, "web")))
    .filter((name) => name !== "dist")
    .map((name) => join("web", name))
  const sources = await Promise.all(
    [...own, ...outside].map((path) => newestMtime(join(root, path))),
  )
  if (built >= Math.max(...sources)) return
  const build = Bun.spawn(["bun", "run", "build"], {
    cwd: root,
    stdout: "inherit",
    stderr: "inherit",
  })
  if ((await build.exited) !== 0) throw new Error("The web build failed.")
}
