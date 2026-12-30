import { describe, expect, test } from "bun:test"

import { nextFollow, ownerInput, type FollowEvent } from "./conversation"

function after(events: FollowEvent[]) {
  return events.reduce(nextFollow, "end" as const)
}

describe("the follow mode of a conversation", () => {
  // The bug: the page kept the view at the end of a growing message after
  // the owner scrolled or jumped to a message, so the view moved away from
  // what the owner read.
  test("a scroll of the owner or a jump stops the follow", () => {
    expect(after(["owner"])).toBe("owner")
    expect(after(["jump"])).toBe("jump")
    // A jump that lands at the end still holds its message.
    expect(after(["jump", "at-end"])).toBe("jump")
  })

  test("the owner at the end or a scroll to the end follows again", () => {
    expect(after(["owner", "at-end"])).toBe("end")
    expect(after(["jump", "owner", "at-end"])).toBe("end")
    expect(after(["jump", "end"])).toBe("end")
  })
})

describe("an input of the owner", () => {
  // The bug (thread-screens 16): End, a wheel down or Space at the end, or a
  // wheel up on a thread that did not overflow, stopped the follow, so the
  // growing reply went under the fold while the owner was at the end.
  test("an input that cannot move the view up keeps the follow", () => {
    expect(ownerInput("end", true, false)).toBe("keep")
    expect(ownerInput("end", false, false)).toBe("keep")
  })

  test("an input that moves the view up stops the follow at once", () => {
    expect(ownerInput("end", false, true)).toBe("owner")
    // A move down after a jump ends the jump, so the end can follow again.
    expect(ownerInput("jump", true, false)).toBe("owner")
  })
})
