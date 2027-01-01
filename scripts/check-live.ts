// Runs the Swift code of the Live Activity and the widget on a Mac, against the
// payloads of the runner and against a test runner (phone/README.md):
//
//   bun run build && bun scripts/check-live.ts
import { mkdir } from "node:fs/promises"
import { join } from "node:path"

import { startDoorRunner } from "../e2e/support/door"
import { addSamples, script } from "./dev-samples"

const root = join(import.meta.dir, "..")
const phone = join(root, "phone")
const program = join(root, ".derived", "live-check")

await mkdir(join(root, ".derived"), { recursive: true })
await Bun.$`swiftc -swift-version 5 -o ${program} ${[
  "modules/tiller-vault/ios/Vault.swift",
  "modules/tiller-vault/ios/Door.swift",
  "modules/tiller-live/ios/Counts.swift",
  "targets/widget/Overview.swift",
  "targets/widget/Words.swift",
  "modules/tiller-live/check/main.swift",
]}`.cwd(phone)

const runner = await startDoorRunner(script)
/** It takes each request and never answers. */
const silent = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  tls: {
    cert: Bun.file(join(runner.folder, "front.crt")),
    key: Bun.file(join(runner.folder, "front.key")),
  },
  idleTimeout: 0,
  fetch: () => new Promise<Response>(() => undefined),
})
let code = 1
try {
  await addSamples(runner)
  const ask = async (path: string, init: RequestInit) => {
    const answer = await fetch(`${runner.url}${path}`, {
      ...init,
      tls: { rejectUnauthorized: false },
    })
    if (!answer.ok) throw new Error(`${path}: ${answer.status}`)
    return answer.json()
  }
  const { credential } = (await ask("/v1/pair/redeem", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      code: new URL(await runner.pair()).hash.slice(1),
      kind: "device",
      client: "phone-app",
      name: "iPhone",
    }),
  })) as { credential: string }
  const counts = await ask("/v1/counts", {
    headers: { authorization: `Bearer ${credential}`, "protocol-version": "2" },
  })
  const machine = (name: string, url: string, bearer = credential) => ({
    runner: name,
    name,
    url,
    credential: bearer,
  })
  // The credential goes through stdin, so no list of processes shows it.
  const check = Bun.spawn(
    [program, join(root, "shared", "notify", "live-push.fixture.json")],
    {
      stdin: new Blob([
        JSON.stringify({
          counts,
          machines: [
            machine("on", runner.url),
            machine("off", "https://localhost:1"),
            machine("hangs", `https://localhost:${silent.port}`),
            machine("forgot", runner.url, `${credential.slice(0, -4)}AAAA`),
          ],
        }),
      ]),
      stdout: "inherit",
      stderr: "inherit",
    },
  )
  code = await check.exited
} finally {
  await silent.stop(true)
  await runner.stop()
}
process.exit(code)
