import { expect, test } from "bun:test"

import { childNoticeText, parseChildNotice } from "./child-notice"

test("the app reads what the child said, whatever its title holds", () => {
  const title = 'Say "x" finished: now'
  const done = { status: "success", subtype: "success" } as const
  const failed = { status: "error", subtype: "error_max_turns" } as const
  expect(parseChildNotice(childNoticeText(title, done, "Done.\n\nx"))).toEqual({
    title,
    text: "Done.\n\nx",
    failed: false,
  })
  expect(parseChildNotice(childNoticeText(title, failed, "Cut"))).toEqual({
    title,
    text: "Cut",
    failed: true,
  })
  expect(parseChildNotice("Do I wait for it?")).toBeNull()
})
