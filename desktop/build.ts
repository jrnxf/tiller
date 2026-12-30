// Bundles the main process and the preload into desktop/dist. The main
// process runs in the Node of Electron, and the preload runs in a sandboxed
// renderer that can require only `electron`, so each is one file.

import { readFileSync } from "node:fs"
import { join } from "node:path"

const here = import.meta.dir
const { version } = JSON.parse(
  readFileSync(join(here, "..", "package.json"), "utf8"),
) as { version: string }

const shared = {
  outdir: join(here, "dist"),
  target: "node",
  external: ["electron"],
  sourcemap: "linked",
  define: { TILLER_VERSION: JSON.stringify(version) },
} satisfies Partial<Bun.BuildConfig>

const builds = await Promise.all([
  Bun.build({
    ...shared,
    entrypoints: [join(here, "main", "index.ts")],
    format: "esm",
    naming: "main.js",
  }),
  Bun.build({
    ...shared,
    entrypoints: [join(here, "preload", "index.ts")],
    format: "cjs",
    naming: "preload.cjs",
  }),
])

for (const build of builds) {
  if (!build.success) {
    for (const log of build.logs) console.error(log)
    process.exit(1)
  }
}
