import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { checkClaudeStatus } from "./status-check"

const folders: string[] = []

afterEach(() => {
  for (const path of folders.splice(0)) rmSync(path, { recursive: true })
})

/** A Claude Code whose `auth status` runs the shell line. */
function claude(status: string) {
  const cwd = mkdtempSync(join(tmpdir(), "claude-status-"))
  folders.push(cwd)
  const executable = join(cwd, "claude")
  writeFileSync(
    executable,
    `#!/bin/sh\nif [ "$1" = --version ]; then echo "2.1.346 (Claude Code)"; else ${status}; fi\n`,
    { mode: 0o755 },
  )
  return { executable, cwd }
}

// The bug: `claude auth status` also prints the account, and Settings or a
// log of the runner then shows the email and the plan of the owner.
test("the sign-in of Claude carries nothing of the account", async () => {
  const answer = (loggedIn: boolean) =>
    `echo '${JSON.stringify({ loggedIn, email: "a@example.com", subscriptionType: "max" })}'; echo a@example.com >&2`

  expect(await checkClaudeStatus(claude(answer(true)))).toEqual({
    version: "2.1.346",
    signedIn: true,
  })
  const out = await checkClaudeStatus(claude(answer(false)))
  expect(out).toMatchObject({ version: "2.1.346", signedIn: false })
  expect(out.command).toEndWith(" auth login")
  expect(JSON.stringify(out)).not.toContain("example.com")
})

// The bug: a Claude Code that answers and leaves a process behind has the
// problem "Did not answer", as that process holds the output open.
test("a Claude Code that leaves a process behind still gives its sign-in", async () => {
  const answer = `sleep 30 & echo '{"loggedIn":true}'`
  expect(
    await checkClaudeStatus({ ...claude(answer), limitMs: 5_000 }),
  ).toEqual({ version: "2.1.346", signedIn: true })
})

// The bug: a Claude Code that hangs keeps its row a skeleton for ever.
test("a Claude Code that does not answer has a problem, not an endless check", async () => {
  const out = await checkClaudeStatus({
    ...claude("sleep 60"),
    limitMs: 1_000,
  })
  expect(out.problem).toBeDefined()
  expect(out.signedIn).toBeUndefined()
})
