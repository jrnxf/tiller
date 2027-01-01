import { expect, test } from "bun:test"

import { outputOf } from "./output"

test("a command that waits with no end kept the runner waiting, and its child stayed", async () => {
  // The shell stays the parent, as the script that starts `tailscale` does.
  const said = await outputOf("/bin/sh", ["-c", "sleep 60 & echo $!; wait"], {
    limitMs: 500,
    max: 1_000,
  })
  expect(said).toMatchObject({ code: null, late: true })
  const child = Number(said?.text)
  expect(child).toBeGreaterThan(1)
  const alive = () => {
    try {
      return process.kill(child, 0)
    } catch {
      return false
    }
  }
  for (let turn = 0; turn < 100 && alive(); turn += 1) await Bun.sleep(20)
  expect(alive()).toBe(false)
})
