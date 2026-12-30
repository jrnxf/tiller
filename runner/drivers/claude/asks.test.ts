import { expect, test } from "bun:test"

import { cutEvent } from "../../thread/cut"
import { claudeCard, FIELDS_MAX } from "./asks"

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
    input,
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
      { label: '"as\\u200broot"', value: "true" },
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
  // A reason that only says that the call needs an answer.
  for (const reason of [
    "This command requires approval",
    "Claude requested permissions to write to /home/user/a, but you haven't granted it yet.",
  ]) {
    expect(why(reason)).toEqual({ label: "File", value: file })
  }
})

// Bug: the size limit of an entry takes the middle out of a long command on
// the card, and a text over the limit of the card ends with no sign.
test("a long Claude call loses a part in silence", () => {
  const command = `echo ${"x".repeat(FIELDS_MAX - 100)} && rm -rf y`
  const stored = cutEvent({
    type: "approval",
    input: { command },
    ...claudeCard("Bash", { command }, {}),
  })
  expect(stored.event.fields[0]?.value).toBe(command)

  const { fields } = claudeCard(
    "mcp__notes__send",
    { text: "x".repeat(FIELDS_MAX * 2), to: "ops", loud: true },
    {},
  )
  expect(fields[0]?.value).toEndWith("x (cut)")
  expect(fields.at(-1)).toEqual({ label: "Not shown", value: "2 more values" })
})
