// The state of the GitHub reads in words (event triggers spec 5.11).
import { expect, test } from "bun:test"

import { checksOf, readWords, troubleWords } from "./event-state"

import type { Automation } from "@jrnxf/tiller/chat/protocol"

const NOW = Date.UTC(2026, 11, 27, 12)

const automation = (more: Partial<Automation>) =>
  ({
    trigger: {
      kind: "event",
      source: "github",
      event: "issue.opened",
      filter: { repository: "acme/web" },
    },
    state: "active",
    deletedAt: null,
    eventTrouble: null,
    eventReadAt: NOW - 40_000,
    ...more,
  }) as Automation

// The bug: the Mac is off, and the page still says that it checks GitHub
// every 60s. The spec fixes the two sentences.
test("a Mac that is offline looks like one that reads GitHub", () => {
  const reads = automation({})
  expect(readWords(reads, "This Mac", NOW)).toBe(
    "GitHub read 40s ago on This Mac",
  )
  const offline = automation({
    eventTrouble: "runner_offline",
    eventReadAt: NOW - 3 * 3_600_000,
  })
  const words = "This Mac is offline. GitHub was read 3h ago."
  expect(readWords(offline, "This Mac", NOW)).toBe(words)
  const trouble = troubleWords(offline, "This Mac", NOW)
  expect(checksOf(offline, "This Mac", trouble)).toEqual({
    main: words,
    sub: null,
  })
})
