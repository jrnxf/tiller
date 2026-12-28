// A thread with a message of the phone in its log.
import {
  ago,
  block,
  message,
  result,
  runStart,
  MODEL,
  type FakeFixture,
} from "./lines"

export const FROM_PHONE_ID = "6f3d9b27-1a4c-4e85-b0f6-2d8c5e7a1b94"

/** The phone of the owner, as the runner writes it in `from`. */
const PHONE = {
  kind: "device",
  device: "0c5e8f21-7d3a-4b96-a1e4-58f9c2d7b6a3",
  name: "Pixel",
  client: "web",
}

export const fromPhone: FakeFixture = {
  id: FROM_PHONE_ID,
  start: {
    title: "Check the race page at phone width",
    place: { repository: "example/race-timer", branch: "fix/race-width" },
    provider: "claude",
    model: MODEL,
    permissionMode: "default",
  },
  state: "idle",
  lines: [
    message("m1", ago(50), "Check the race page at 390px."),
    runStart("m1", ago(50)),
    ...block(
      "m1",
      1,
      "text",
      "The race page fits at 390px.\n\nThe timer keeps one line.",
      ago(49, 40),
      ago(49, 30),
    ),
    result("m1", ago(49, 30)),
    {
      turn: "m2",
      ago: ago(40),
      event: {
        type: "user.message",
        text: "Also check the timer at 320px.",
        from: PHONE,
      },
    },
    runStart("m2", ago(40)),
    ...block(
      "m2",
      2,
      "text",
      "The timer fits at 320px too.",
      ago(39, 50),
      ago(39, 40),
    ),
    result("m2", ago(39, 40)),
  ],
}
