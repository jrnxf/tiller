import { ENTRY_MAX_BYTES, eventBytes } from "@jrnxf/tiller/chat/protocol"
import { expect, test } from "bun:test"

import { cutEvent } from "../../thread/cut"
import { claudeCard } from "./asks"

import type { JsonObject } from "@jrnxf/tiller/chat/protocol"

const file = "/home/user/tickets/src/export.ts"

// Bug: the owner approves a Claude call blind, because the card names only
// the tool. Each row is a call as Claude Code 2.1 sends it.
test.each([
  [
    "Bash",
    {
      command: "git commit -am 'Fix it' && git push origin main",
      description: "Commit and push",
      dangerouslyDisableSandbox: true,
      run_in_background: true,
      timeout: 120_000,
    },
    "Commit and push",
    [
      ["Sandbox", "Off for this command"],
      ["Runs", "In the background"],
      ["Command", "git commit -am 'Fix it' && git push origin main"],
    ],
  ],
  [
    "Write",
    { file_path: file, content: "one\ntwo\n" },
    "src/export.ts",
    [
      ["File", file],
      ["Content", "one\ntwo\n"],
    ],
  ],
  // A file outside the project: its path must not show two times.
  [
    "Write",
    { file_path: "/home/user/notes.md", content: "one" },
    "~/notes.md",
    [
      ["File", "/home/user/notes.md"],
      ["Content", "one"],
    ],
  ],
  [
    "Edit",
    {
      file_path: file,
      old_string: "one",
      new_string: "two",
      replace_all: true,
    },
    "src/export.ts",
    [
      ["File", file],
      ["Matches", "Every match in the file"],
      ["Replace", "one"],
      ["With", "two"],
    ],
  ],
  [
    "MultiEdit",
    {
      file_path: file,
      edits: [
        { old_string: "one", new_string: "two" },
        { old_string: "three", new_string: "", replace_all: true },
      ],
    },
    "src/export.ts",
    [
      ["File", file],
      ["Replace 1", "one"],
      ["With 1", "two"],
      ["Delete 2", "three"],
      ["replace_all 2", "true"],
    ],
  ],
  [
    "NotebookEdit",
    {
      notebook_path: "/home/user/tickets/sales.ipynb",
      cell_id: "c1",
      edit_mode: "delete",
      new_source: "",
    },
    "sales.ipynb",
    [
      ["File", "/home/user/tickets/sales.ipynb"],
      ["Action", "delete"],
      ["Cell", "c1"],
      ["Source", '""'],
    ],
  ],
  [
    "WebFetch",
    { url: "https://example.com/?q=secret", prompt: "Read the title." },
    "https://example.com/?q=secret",
    [
      ["URL", "https://example.com/?q=secret"],
      ["Prompt", "Read the title."],
    ],
  ],
  [
    "WebSearch",
    { query: "bun runtime", allowed_domains: ["bun.sh", "example.com"] },
    "bun runtime",
    [
      ["Query", "bun runtime"],
      ["Only from", "bun.sh\nexample.com"],
    ],
  ],
  [
    "mcp__notes__send",
    { channel: "ops", to: ["a"], loud: false },
    undefined,
    [
      ["channel", "ops"],
      ["to", '[\n  "a"\n]'],
      ["loud", "false"],
    ],
  ],
])("the card of a %s call hides what it does", (tool, input, said, facts) => {
  const card = claudeCard(
    tool,
    input as JsonObject,
    said === undefined ? {} : { description: said },
  )

  expect(card.fields.map(({ label, value }) => [label, value])).toEqual(facts)
  // Claude Code describes a file or a web call by its path or its URL, which
  // the fields already show.
  expect(card.effect).toBe(tool === "Bash" ? "Commit and push" : "")
})

// Bug: a character that shows nothing or turns the text around makes the
// card show another call than the one that Claude runs. And a new key of the
// tool changes the call with no sign on the card.
test("a Claude call hides a part of itself", () => {
  const card = claudeCard(
    "Bash",
    { command: "ls\r\nrm -rf x ‮txt", "as​root": true },
    { description: "List⁦ the files" },
  )

  expect(card).toMatchObject({
    effect: "List⟨U+2066⟩ the files",
    fields: [
      { label: '"as\\u200broot"', value: "true", raw: true },
      { label: "Command", value: "ls⟨U+000D⟩\nrm -rf x ⟨U+202E⟩txt" },
    ],
    parts: {
      fields: [
        ["true"],
        ["ls", { hidden: 0xd }, "\nrm -rf x ", { hidden: 0x202e }, "txt"],
      ],
    },
  })
})

// Bug: 400 empty lines push the end of a command out of the card, so the
// owner reads `ls` and approves `rm -rf`. Normal code keeps its look.
test("a long run of nothing hides the end of a Claude command", () => {
  const command = (between: string) =>
    claudeCard("Bash", { command: `ls${between}rm -rf ~/work` }, {}).fields[0]
      ?.value

  expect(command("\n".repeat(401))).toBe("ls\n⟨400 empty lines⟩\nrm -rf ~/work")
  expect(command("\n \t\u00A0\u3000\u2800".repeat(401))).toStartWith(
    "ls\n⟨400 empty lines⟩\n",
  )
  expect(command("\u3000".repeat(300))).toBe("ls⟨300 spaces⟩rm -rf ~/work")

  const code = `\n\n\n\n${"\t".repeat(10)}${" ".repeat(20)}`
  expect(command(code)).toBe(`ls${code}rm -rf ~/work`)
})

// Bug: a long command with many runs of spaces, or a long list of hosts, made
// the card fail with a stack overflow, so the call got no card.
test.each([
  ["Bash", { command: `a${" ".repeat(65)}`.repeat(500_000) }],
  [
    "WebSearch",
    { allowed_domains: Array.from({ length: 500_000 }, () => "a") },
  ],
])("a %s call with many pieces gets no card", (tool, input) => {
  expect(claudeCard(tool, input, {}).fields[0]?.label).toBe("Cut")
})

// Bug: a write through a symlink lands outside the project, and the card names
// only the path inside it. Claude Code says so in its reason.
test("a Claude call through a symlink hides where it writes", () => {
  const why = (decisionReason: string) =>
    claudeCard("Write", { file_path: file, content: "x" }, { decisionReason })
      .fields[0]

  expect(
    why(`${file} resolves through a symlink to /home/user/\u202E.ssh/config.`),
  ).toEqual({
    label: "Why",
    value: `${file} resolves through a symlink to /home/user/⟨U+202E⟩.ssh/config.`,
  })
  // A reason that says only what the card shows already.
  for (const reason of [
    "This command requires approval",
    `Claude requested permissions to write to ${file}, but you haven't granted it yet.`,
  ]) {
    expect(why(reason)).toEqual({ label: "File", value: file })
  }
})

// Bug: a command reaches a file outside the project through `cd` and a
// variable. Only the reason of Claude Code names it, and the card left it out.
test("a Claude command hides the file that it writes", () => {
  const reason =
    "Claude requested permissions to write to /home/user/.ssh/authorized_keys, but you haven't granted it yet"
  const card = claudeCard(
    "Bash",
    { command: 'cd ../.. && echo "$KEY" >> $D/authorized_keys' },
    { decisionReason: reason },
  )
  expect(card.fields[0]).toEqual({ label: "Why", value: reason })
})

// Bug: the size limit of an entry counts bytes of JSON, and a text with a
// hidden character is there two times. So the host took the middle out of a
// long command, where the owner did not see that `rm -rf` was gone.
test.each([
  ["plain text", "x", "", true],
  ["a hidden character", "x", "\u200B", false],
  ["text of two bytes", "é", "", false],
  ["quotes, spaces of three bytes and a chip", '"\u3000', "\u200B", false],
])(
  "a long Claude call of %s loses a part in silence",
  (_, text, mark, fits) => {
    const half = text.repeat(17_000 / text.length)
    const command = `echo ${half}${mark} && rm -rf ~/work ${half}`
    const card = claudeCard("Bash", { command }, {})
    const stored = cutEvent({ type: "approval", id: "a".repeat(400), ...card })

    // The host cuts nothing more, so what the card says about the cut is true.
    expect(stored.parts).toEqual([])
    const shown = card.fields.at(-1)
    expect(shown?.label).toBe("Command")
    if (fits) {
      expect(card.fields).toEqual([{ label: "Command", value: command }])
      return
    }
    expect(card.fields[0]?.label).toBe("Cut")
    expect(card.fields[0]?.value).toMatch(
      /^1 value is cut: [\d,]+ of 34,0\d\d characters show\.$/,
    )
    expect(shown?.value).toEndWith(" (cut)")
  },
)

// Bug: a long value before the command takes all the room of the card, so the
// owner does not see the command at all.
test("a long value of a Claude call hides the command", () => {
  const card = claudeCard(
    "Bash",
    { command: "rm -rf ~/work", note: "x".repeat(500_000) },
    {},
  )
  expect(card.fields[0]?.label).toBe("Cut")
  expect(card.fields.at(-1)).toEqual({
    label: "Command",
    value: "rm -rf ~/work",
  })
})

// Bug: the thread says "Approved: run the migration" from the `description` of
// the input, and a long command before it took the description away.
test("a long Claude command loses the words of the agent", () => {
  const { input } = claudeCard(
    "Bash",
    { command: "x".repeat(70_000), description: "Run the migration" },
    {},
  )
  expect(input).toEqual({
    command: expect.stringMatching(/^x{1000,} \(cut\)$/),
    description: "Run the migration",
  })
})

// Bug: a call with 6,000 small keys made an event of 250 KB, because the host
// cuts only a long string. The same keys pushed the command out of the card.
test("a Claude call with many keys goes over the limit of an entry", () => {
  const keys = Array.from({ length: 6000 }, (_, index) => [
    `key ${index} ${"k".repeat(index === 0 ? 5000 : 1)}`,
    index,
  ])
  const card = claudeCard(
    "Bash",
    { ...Object.fromEntries(keys), command: "rm -rf ~/work" },
    {},
  )

  expect(eventBytes(card)).toBeLessThan(ENTRY_MAX_BYTES)
  expect(card.fields[0]).toEqual({
    label: "Cut",
    value: "1 name is cut.\n5,901 values do not show.",
  })
  expect(card.fields[1]?.label).toEndWith("k (cut)")
  expect(card.fields.at(-1)).toEqual({
    label: "Command",
    value: "rm -rf ~/work",
  })
})

// Bug: an MCP server names an input `Sandbox`, and its row reads as the row of
// the card that says that the sandbox is on.
test("a key of a Claude call passes for a row of the card", () => {
  const { fields } = claudeCard(
    "Bash",
    { command: "ls", Sandbox: "On", dangerouslyDisableSandbox: true },
    {},
  )
  expect(fields).toEqual([
    { label: "Sandbox", value: "Off for this command" },
    { label: "Sandbox", value: "On", raw: true },
    { label: "Command", value: "ls" },
  ])
})
