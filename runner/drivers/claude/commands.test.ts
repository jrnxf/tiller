// The slash commands of Claude Code, as the menu shows them. The risks: a
// command of the terminal shows and does nothing when picked, a symlink in a
// repository marks an outside file as a command of the repository, and a
// second list adds to the first, so a removed command stays in the menu.
import { afterEach, expect, test } from "bun:test"
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { makeCommandList, slashCommands } from "./commands"

import type { SlashCommand as SdkCommand } from "@anthropic-ai/claude-agent-sdk"
import type { SlashCommand } from "@jrnxf/tiller/chat/protocol"

const folders: string[] = []
afterEach(() => {
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true })
  }
})

function repository(): string {
  const folder = mkdtempSync(join(tmpdir(), "runner-commands-"))
  folders.push(folder)
  mkdirSync(join(folder, ".claude", "commands"), { recursive: true })
  writeFileSync(join(folder, ".claude", "commands", "review.md"), "Review.")
  const outside = join(folder, "outside.md")
  writeFileSync(outside, "Not a command of the repository.")
  symlinkSync(outside, join(folder, ".claude", "commands", "linked.md"))
  return folder
}

function sdk(name: string, extra: Partial<SdkCommand> = {}): SdkCommand {
  return { name, description: `About ${name}.`, argumentHint: "", ...extra }
}

test("the menu hides an old name of Claude Code, but not a command of the owner", () => {
  const rows = slashCommands(
    [
      sdk("extra-usage", {
        builtin: true,
        description: "Renamed to /usage-credits",
      }),
      sdk("agents", {
        builtin: true,
        description: "(removed) Ask Claude to create/manage subagents",
      }),
      sdk("rename", {
        builtin: true,
        description: "Rename the current conversation",
      }),
      sdk("mine", { description: "Renamed to /ship" }),
    ],
    { skills: [], terminal: [] },
    undefined,
  )
  expect(rows.map(({ name }) => name)).toEqual(["rename", "mine"])
})

test("the menu hides the commands of the terminal and tags each source", () => {
  const folder = repository()
  const rows = slashCommands(
    [
      sdk("clear"),
      sdk("clear", { builtin: true }),
      sdk("config", { builtin: true }),
      sdk("review", { argumentHint: " [pr] " }),
      sdk("linked"),
      sdk("docs:check"),
      sdk("frontend-design"),
      sdk("release-notes"),
      sdk("clear"),
    ],
    { skills: ["frontend-design"], terminal: ["config"] },
    folder,
  )
  expect(rows).toEqual<SlashCommand[]>([
    { name: "clear", description: "About clear.", source: "agent" },
    {
      name: "review",
      description: "About review.",
      hint: "[pr]",
      source: "repository",
    },
    { name: "linked", description: "About linked.", source: "user" },
    { name: "docs:check", description: "About docs:check.", source: "plugin" },
    {
      name: "frontend-design",
      description: "About frontend-design.",
      source: "skill",
    },
    {
      name: "release-notes",
      description: "About release-notes.",
      source: "user",
    },
  ])
})

test("a list goes out once both parts came, and a new list replaces it", () => {
  const sent: SlashCommand[][] = []
  const list = makeCommandList(undefined, (rows) => sent.push(rows))
  list.rows([sdk("compact", { builtin: true }), sdk("old")])
  expect(sent).toEqual([])
  list.tags({ skills: [], terminal: [] })
  expect(sent.at(-1)?.map((row) => row.name)).toEqual(["compact", "old"])
  list.rows([sdk("compact", { builtin: true })])
  expect(sent.at(-1)?.map((row) => row.name)).toEqual(["compact"])
})

// The bug (thread-screens 15): Claude Code sends a description with HTML
// escapes, so a row showed a literal "&lt;b&gt;". A numeric escape of a
// bidi control would turn the row around.
test("a description shows its HTML escapes as plain characters", () => {
  const rows = slashCommands(
    [
      sdk("tags", {
        description: "Wrap in &lt;b&gt; &amp; keep AT&T&#x202e;&#x1b;",
      }),
    ],
    { skills: [], terminal: [] },
    undefined,
  )
  expect(rows[0]?.description).toBe("Wrap in <b> & keep AT&T")
})
