import { expect, test } from "bun:test"

import {
  approvalFit,
  type AskedCall,
  type AskingThread,
  FIT_CHARACTERS,
} from "./approval-fit"

const thread = (provider: string): AskingThread => ({
  provider,
  place: { repository: "example/games", folder: "/home/user/games" },
})

const claude = (command: string, more: Partial<AskedCall> = {}): AskedCall => ({
  toolName: "Bash",
  input: { command, description: "Run it", timeout: 1000 },
  effect: "Run it",
  fields: [{ label: "Command", value: command }],
  calls: 1,
  ...more,
})

const codex = (command: string, input: object = {}): AskedCall => {
  const cwd = "/home/user/games"
  return {
    toolName: "Bash",
    input: { command, cwd, ...input },
    effect: `In ${cwd}\n$ ${command}`,
    fields: [{ label: "Why", value: "I need the branch." }],
    calls: 1,
  }
}

// Bug: I approve from the lock screen, and more runs than the alert showed.
test("a request fits only when one short line shows all of it", () => {
  const long = "語".repeat(FIT_CHARACTERS)
  const fits: [AskedCall, string][] = [
    [claude("git push"), "claude"],
    [claude(long), "claude"],
    [claude("git push", { grant: { ends: "With this thread." } }), "claude"],
    [
      claude("ls", { input: { command: "ls", run_in_background: false } }),
      "claude",
    ],
    [codex("git push"), "codex"],
  ]
  for (const [call, provider] of fits) {
    expect(approvalFit(call, thread(provider))).toEqual({
      fits: true,
      text: String(call.input?.command),
    })
  }
  expect(approvalFit(claude(`${long}x`), thread("claude"))).toEqual({
    fits: false,
    text: "The command is too long to show here.",
  })

  const row = { label: "Command", value: "ls" }
  const open: [string, AskedCall, string?][] = [
    ["two lines", claude("git push\ngit status")],
    ["a tab", claude("ls\trm")],
    ["a bidi mark", claude("rm \u202Etxt.exe")],
    ["a control character", claude("ls\u0007")],
    ["letters that are too wide", claude("echo \u{1242B}; rm a")],
    ["letters from right to left", claude("rm \u05D0 \u05D1")],
    ["a long blank", claude(`ls${" ".repeat(90)}; rm a`)],
    ["another tool", claude("ls", { toolName: "Edit" })],
    ["the words of another agent", claude("ls"), "acp"],
    ["two calls", claude("ls", { calls: 2 })],
    ["a card with another command", claude("rm a", { fields: [row] })],
    [
      "a switch that is on",
      claude("ls", {
        input: { command: "ls", dangerouslyDisableSandbox: true },
      }),
    ],
    [
      "a reason of Claude Code",
      claude("ls", { fields: [{ label: "Why", value: "A way out" }, row] }),
    ],
    [
      "another folder of Claude Code",
      claude("git push", {
        grant: { ends: "With this thread.", folder: "~/other" },
      }),
    ],
    ["another folder", codex("rm -r build", { cwd: "/home/user" }), "codex"],
    ["a network host", codex("curl a", { host: "example.com" }), "codex"],
    [
      "input for a command that runs",
      codex("y", { command: undefined, stdin: "y" }),
      "codex",
    ],
  ]
  for (const [name, call, provider = "claude"] of open) {
    expect([name, approvalFit(call, thread(provider)).fits]).toEqual([
      name,
      false,
    ])
  }
})
