// The lines of reminders (automations spec 5.6): a thread with one that was
// on time and one that came late, and a thread with reminders and no turn.
import {
  ago,
  block,
  message,
  result,
  runStart,
  MODEL,
  type FakeFixture,
} from "./lines"

export const REMINDERS_ID = "a1c5e3f7-6db5-418a-a30c-9f7b5c1d4e87"
export const REMINDER_ONLY_ID = "b2d6f4a8-7ec6-429b-b41d-0a8c6d2e5f98"

const AUTOMATION = "c3e7a5b9-8fd7-43ac-852e-1b9d7e3f6a09"

/** A `reminder` entry that came `late` ms after its due time. */
function reminder(at: number, text: string, late = 0) {
  return {
    ago: at,
    event: {
      type: "reminder",
      text,
      // The fixture has no clock of its own: the start of the page is near
      // the start of the fake source.
      dueAt: Date.now() - at - late,
      automation: AUTOMATION,
      name: "Check the deploy",
    },
  }
}

const start = {
  place: { repository: "example/race-timer", branch: "main" },
  provider: "claude",
  model: MODEL,
  permissionMode: "default",
}

export const reminders: FakeFixture = {
  id: REMINDERS_ID,
  start: { ...start, title: "Deploy the start list" },
  state: "idle",
  lines: [
    message("r1", ago(300), "Deploy the start list to the staging site."),
    runStart("r1", ago(300)),
    ...block(
      "r1",
      1,
      "text",
      "The start list is on the staging site. All checks pass.",
      ago(299, 50),
      ago(299, 40),
    ),
    result("r1", ago(299, 40)),
    reminder(ago(120), "Check the error rate of the staging site."),
    reminder(
      ago(8),
      "Tell the timing team that the start list is ready, and ask them for the bib numbers of the last wave.",
      ago(37),
    ),
  ],
}

export const remindersOnly: FakeFixture = {
  id: REMINDER_ONLY_ID,
  start: { ...start, title: "Race day" },
  state: "idle",
  lines: [
    reminder(ago(26 * 60), "Charge the timing boxes."),
    reminder(ago(2), "Charge the timing boxes."),
  ],
}

export const reminderThreads = [reminders, remindersOnly]
