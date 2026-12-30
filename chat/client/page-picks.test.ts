import { expect, test } from "bun:test"

import { pagePicks } from "./page-picks"
import { CLAUDE_PROVIDER } from "./providers"
import { lastModel, storedSettings, withLastModel } from "./settings"
import { memoryStorage } from "./threads"

const OPUS = "claude-opus-5-5"
const SONNET = "claude-sonnet-5-5"
const HAIKU = "claude-haiku-5-5"
const NO_DRAFT = null

function setUp(draft: Parameters<typeof pagePicks>[1]) {
  const settings = storedSettings(memoryStorage())
  /** A pick in Settings, or on another page. */
  const elsewhere = (model: string) =>
    settings.write(withLastModel(settings.read(), "claude", model))
  elsewhere(OPUS)
  const page = pagePicks(settings, draft)
  let shown = lastModel(page.read(), CLAUDE_PROVIDER)
  // The page draws again only when the picks tell it to.
  page.subscribe(() => {
    shown = lastModel(page.read(), CLAUDE_PROVIDER)
  })
  return { page, elsewhere, shown: () => shown }
}

// The bug: the owner picks a model in Settings, and the open new thread page
// starts the thread on the old one.
test("the new thread page follows a pick in Settings until it has its own", () => {
  const { page, elsewhere, shown } = setUp(NO_DRAFT)
  elsewhere(SONNET)
  expect(shown()).toBe(SONNET)

  page.pick("claude", HAIKU, undefined)
  elsewhere(OPUS)
  expect(shown()).toBe(HAIKU)
})

test("a draft that opens keeps its model over a pick in Settings", () => {
  const { elsewhere, shown } = setUp({
    provider: "claude",
    model: HAIKU,
    effort: null,
  })
  elsewhere(SONNET)
  expect(shown()).toBe(HAIKU)
})

// The bug: a send waits for an upload or gets a Retry, a pick in Settings
// changes its model, and the Retry starts a second thread.
test("a send keeps its model until it ends", () => {
  const { page, elsewhere, shown } = setUp(NO_DRAFT)
  page.hold()
  elsewhere(SONNET)
  // A second press of Send, after no answer.
  page.hold()
  expect(shown()).toBe(OPUS)

  page.release()
  expect(shown()).toBe(SONNET)
})
