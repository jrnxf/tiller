// `bun run test:desktop`: builds the web UI and the shell, then runs the
// hidden Electron check (desktop/e2e). No window shows. On Linux, run it
// under a display server such as `xvfb-run -a`.

import { join } from "node:path"

import { hiddenElectronBinary } from "./electron-binary"

const desktop = join(import.meta.dir, "..")
const root = join(desktop, "..")

async function run(cmd: string[]): Promise<void> {
  const proc = Bun.spawn(cmd, {
    cwd: root,
    stdout: "inherit",
    stderr: "inherit",
  })
  if ((await proc.exited) !== 0) process.exit(1)
}

await run(["bun", "run", "build"])
await run(["bun", join(desktop, "build.ts")])
await hiddenElectronBinary()
await run([
  "bunx",
  "--bun",
  "playwright",
  "test",
  "-c",
  join(desktop, "playwright.config.ts"),
  ...process.argv.slice(2),
])
