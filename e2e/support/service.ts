// The global setup of the browser tests. It serves web/dist from the fake
// service on a free port. The service uses a throwaway Postgres cluster and
// starts no agent in code, so no model runs. Playwright calls the returned function
// at the end of the run, also after a failed test.
import { stat } from "node:fs/promises"
import { join } from "node:path"

import { startFakeService } from "../../scripts/fake-service"

const root = join(import.meta.dir, "../..")
const dist = join(root, "web/dist")

async function newestMtime(path: string): Promise<number> {
  const info = await stat(path)
  if (!info.isDirectory()) return info.mtimeMs
  const { readdir } = await import("node:fs/promises")
  let newest = info.mtimeMs
  for (const name of await readdir(path)) {
    newest = Math.max(newest, await newestMtime(join(path, name)))
  }
  return newest
}

// The tests serve the build as it is. A missing or older build is built
// again once, so a test never runs against an old UI. The web build bundles
// the shared chat code and parts of platform/ too, so a change there counts.
async function ensureBuild(): Promise<void> {
  const built = await stat(join(dist, "index.html")).then(
    (info) => info.mtimeMs,
    () => 0,
  )
  const sources = await Promise.all([
    newestMtime(join(root, "web/src")),
    newestMtime(join(root, "web/index.html")),
    newestMtime(join(root, "web/vite.config.ts")),
    newestMtime(join(root, "web/public")),
    newestMtime(join(root, "chat")),
    newestMtime(join(root, "platform")),
  ])
  if (built >= Math.max(...sources)) return
  const build = Bun.spawn(["bun", "run", "build"], {
    cwd: root,
    stdout: "inherit",
    stderr: "inherit",
  })
  if ((await build.exited) !== 0) throw new Error("The web build failed.")
}

export default async function globalSetup(): Promise<() => Promise<void>> {
  await ensureBuild()
  const service = await startFakeService({ agents: false })
  process.env.E2E_BASE_URL = service.url
  process.env.E2E_SESSION = service.session
  process.env.E2E_DATABASE_URL = service.databaseUrl
  return () => service.stop()
}
