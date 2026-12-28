import {
  bandOf,
  openCardOf,
  type ListThread,
  type OpenCardEntry,
  type ThreadRow,
} from "@jrnxf/tiller/chat/client"
import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"

import { BandSide } from "./full-list"
import { ShownText } from "./shown-text"

// The bug: a thread row showed a hidden character of an option label as the
// text `⟨U+202E⟩`, so model text could write the same words in a label and
// pass them off as a hidden character.
test("a thread row shows a hidden character as a chip that model text cannot fake", () => {
  const event = {
    type: "approval",
    id: "a1",
    toolName: "Bash",
    question: "Codex wants to run `ls ⟨U+202E⟩x`.",
    effect: "",
    fields: [],
    calls: 1,
    state: "pending",
    options: [
      { id: "allow", label: "Allow ⟨U+202E⟩x", kind: "allow_once" },
      { id: "deny", label: "Deny ⟨U+202E⟩", kind: "reject_once" },
    ],
    parts: {
      question: ["Codex wants to run `ls ", { hidden: 0x202e }, "x`."],
      // Model text that writes the escape is a string piece.
      options: [["Allow ", { hidden: 0x202e }, "x"], ["Deny ⟨U+202E⟩"]],
    },
  } as unknown as OpenCardEntry["event"]
  const now = Date.UTC(2026, 11, 20, 12)
  const summary: ThreadRow = {
    id: "00000000-0000-4000-8000-000000000001",
    runner: "runner-1",
    title: "Fix the login form",
    state: "waiting",
    needsYou: true,
    place: { repository: "acme/web", branch: "fix/login" },
    provider: "codex",
    model: "gpt-5",
    firstAt: now - 60_000,
    lastAt: now - 60_000,
    seq: 1,
    archived: false,
  }
  const thread: ListThread = {
    source: "runner",
    place: "mac",
    summary,
  }
  const band = bandOf({
    summary,
    seenSeq: 0,
    openCard: openCardOf([{ seq: 1, event }]),
    now,
  })
  const html = renderToStaticMarkup(
    <BandSide thread={thread} band={band} onOpen={() => {}} />,
  )

  // The question and the first label each draw one chip.
  const chips = html.match(/data-slot="hidden-char"/g) ?? []
  expect(chips).toHaveLength(2)
  expect(html).not.toContain("Allow ⟨U+202E⟩x")
  // The name that a screen reader reads from a button: a chip by its label,
  // with a space after it, so the label does not run into the next word.
  const buttons = html.match(/<button[^>]*>.*?<\/button>/g) ?? []
  const names = buttons.map((button) =>
    button
      .replaceAll(/<span[^>]*aria-label="([^"]*)"[^>]*>[^<]*<\/span>/g, "$1")
      .replaceAll(/<[^>]+>/g, ""),
  )
  expect(names).toEqual(["Allow Hidden character U+202E x", "Deny ⟨U+202E⟩"])
  // The written escape stays plain text, with no chip.
  expect(buttons[1]).not.toContain('data-slot="hidden-char"')
})

// The bug: a text piece that held a raw hidden character passed the check
// of its shape, so every row drew the character raw, and `txt.exe` could
// read as `exe.txt`. Only the runner's splitter kept such a piece out.
test("a text piece with a raw hidden character shows the text form instead", () => {
  const row = (text: string, parts: unknown[]) =>
    renderToStaticMarkup(<ShownText text={text} parts={parts} />)

  const raw = row("ls ⟨U+202E⟩txt.exe", ["ls \u202Etxt.exe"])
  expect(raw).not.toContain("\u202E")
  expect(raw).toContain("ls ⟨U+202E⟩txt.exe")
  expect(row("a⟨U+200B⟩b", ["a\u200Bb"])).toBe("a⟨U+200B⟩b")

  // A newline and a tab stay text in a piece of lines, so its chips stay.
  const lines = row("a\n\tb⟨U+202E⟩", ["a\n\tb", { hidden: 0x202e }])
  expect(lines).toContain('data-slot="hidden-char"')
})
