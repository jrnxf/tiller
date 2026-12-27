import { expect, test } from "bun:test"
import { tmpdir } from "node:os"

import { makeSandboxCheck } from "./sandbox-check"

import type { query } from "@anthropic-ai/claude-agent-sdk"

// Bug: a runner with no sandbox offers a start with no folder, so the owner
// writes a message for a thread that cannot start. The error is the one that
// Claude Code gave on a Linux host with no bwrap (2026-12-27).
test("a runner with no sandbox offers a start with no folder", async () => {
  let failure: Error | null = Object.assign(
    new Error(
      "Claude Code returned an error result: Sandbox required but unavailable: sandbox is enabled but dependencies are missing: bubblewrap (bwrap) not installed, socat not installed · install missing tools (e.g. apt install bubblewrap socat) or see https://code.claude.com/docs/en/sandboxing. Set sandbox.failIfUnavailable=false to allow unsandboxed execution.",
    ),
    { startupFailureReason: "sandbox_required_unavailable" },
  )
  const fake = () => ({
    initializationResult: () =>
      failure === null ? Promise.resolve({}) : Promise.reject(failure),
  })
  const sandbox = makeSandboxCheck({
    cwd: tmpdir(),
    query: fake as unknown as typeof query,
  })
  await sandbox.check()
  const off = "Host has no sandbox (bwrap and socat are missing)"
  expect(sandbox.reason()).toBe(off)
  // A failure that is not of the sandbox changes nothing.
  failure = new Error("Claude Code is not signed in.")
  await sandbox.check()
  expect(sandbox.reason()).toBe(off)
  // The owner installs the tools.
  failure = null
  await sandbox.check()
  expect(sandbox.reason()).toBeNull()
})
