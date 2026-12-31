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

// The bug: a thread row showed a hidden character of the question as the text
// `⟨U+202E⟩`, so model text could write the same words and pass them off as a
// hidden character.
test("a thread row shows a hidden character as a chip that model text cannot fake", () => {
  const event = {
    type: "approval",
    id: "a1",
    toolName: "Bash",
    question: "Codex wants to run `ls ⟨U+202E⟩x⟨U+200B⟩`.",
    effect: "",
    fields: [],
    calls: 1,
    state: "pending",
    parts: {
      // Model text that writes the escape is a string piece.
      question: ["Codex wants to run `ls ", { hidden: 0x202e }, "x⟨U+200B⟩`."],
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

  // The real character draws a chip. The written escape stays plain text.
  const chips = html.match(/data-slot="hidden-char"/g) ?? []
  expect(chips).toHaveLength(1)
  expect(html).not.toContain("ls ⟨U+202E⟩x")
  expect(html).toContain("x⟨U+200B⟩`.")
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
