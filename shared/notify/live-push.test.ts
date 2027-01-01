import { expect, test } from "bun:test"

import { buildLivePayload } from "./live-push"
import fixture from "./live-push.fixture.json"

// Bug: a field changes its name here, Swift reads none of it, and the counts on
// my Lock Screen stand still with no error. The phone app reads the same file.
test("each payload has the form that the phone reads", () => {
  const { start, update, end } = fixture
  const parse = (text: string): unknown => JSON.parse(text)
  expect(
    parse(
      buildLivePayload(
        { event: "start", attributes: start.aps.attributes },
        { needsYou: 0, working: 1, at: 1_798_700_000 },
      ),
    ),
  ).toEqual(start)
  expect(
    parse(
      buildLivePayload(
        { event: "update" },
        {
          needsYou: 1,
          working: 3,
          thread: "7d1f0a52-6f4f-4a55-8f0e-5d5c1b9f2a10",
          at: 1_798_700_060,
        },
      ),
    ),
  ).toEqual(update)
  expect(
    parse(
      buildLivePayload(
        { event: "end" },
        { needsYou: 0, working: 0, at: 1_798_703_600 },
      ),
    ),
  ).toEqual(end)
})
