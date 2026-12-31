// The receipts of automations (automations spec 5.12): a thread that made an
// automation, one whose automation starts on a GitHub event, and a thread that
// made a reminder and then changed it. The fake source keeps no automation, so a
// card says that its automation is deleted.
import { describeTrigger } from "@shared/automations/trigger"

import {
  ago,
  block,
  call,
  message,
  result,
  runStart,
  MODEL,
  type FakeFixture,
  type Line,
} from "./lines"

import type {
  AutomationTrigger,
  EventTrigger,
} from "@jrnxf/tiller/chat/protocol"

export const AUTOMATION_RECEIPT_ID = "d4b1c7e2-5a90-4f36-9c8d-2e7f6a1b3c54"
export const EVENT_RECEIPT_ID = "b8f5fbc6-9ed4-437a-81c1-6cbdae5f7098"
export const REMINDER_RECEIPT_ID = "e5c2d8f3-6ba1-4047-8d9e-3f8a7b2c4d65"

const ZONE = "America/New_York"

/** The fields of an automation, as the runner keeps them in an entry. */
function fields(rule: string | EventTrigger, more: Record<string, unknown>) {
  const trigger: AutomationTrigger =
    typeof rule === "string"
      ? { kind: "time", rule: { type: "cron", cron: rule, timeZone: ZONE } }
      : rule
  const { words, next } = describeTrigger(trigger, new Date())
  return {
    trigger,
    words,
    state: "active",
    next: next.map(({ at }) => at),
    runner: null,
    place: null,
    result: null,
    thread: null,
    provider: null,
    model: null,
    effort: null,
    permissionMode: null,
    quiet: null,
    dailyCap: null,
    ...more,
  }
}

/** A turn of one tool call that made or changed an automation. */
function turn({
  id,
  at,
  ask,
  tool,
  answer,
  automation,
  event,
}: {
  id: string
  at: number
  ask: string
  tool: string
  answer: string
  automation: string
  event: Record<string, unknown>
}): Line[] {
  return [
    message(id, ago(at), ask),
    runStart(id, ago(at)),
    ...call(
      id,
      1,
      tool,
      { id: automation },
      ago(at, -1),
      ago(at, -2),
      JSON.stringify({ id: automation }),
    ),
    {
      turn: id,
      ago: ago(at, -2),
      event: {
        type: "automation.link",
        automation,
        toolUseId: `toolu_${id}_1`,
        ...event,
      },
    },
    ...block(id, 2, "text", answer, ago(at, -3), ago(at, -6)),
    result(id, ago(at, -6)),
  ]
}

const automation: FakeFixture = {
  id: AUTOMATION_RECEIPT_ID,
  start: {
    title: "Merge queue",
    place: { repository: "acme/web", branch: "main" },
    provider: "claude",
    model: MODEL,
    permissionMode: "acceptEdits",
  },
  state: "idle",
  lines: turn({
    id: "a1",
    at: 3,
    ask: "every 2 hours on weekdays from 8 to 6, get my open pull requests merge-ready",
    tool: "mcp__automations__automate",
    answer:
      "I made an automation. It checks each open pull request of yours in `acme/web` and posts what it did here.",
    automation: "f6d3e9a4-7cb2-4158-9eaf-4a9b8c3d5e76",
    event: {
      act: "made",
      after: fields("0 8-18/2 * * 1-5", {
        kind: "run",
        name: "Get my pull requests merge-ready",
        prompt:
          "Check each open pull request of mine. Fix what stops the merge.",
        runner: "runner-fake-01",
        place: { repository: "acme/web", branch: "main" },
        result: "fresh_session",
        thread: AUTOMATION_RECEIPT_ID,
        provider: "claude",
        model: MODEL,
        permissionMode: "acceptEdits",
        quiet: false,
        dailyCap: 24,
      }),
    },
  }),
}

const onEvent: FakeFixture = {
  id: EVENT_RECEIPT_ID,
  start: {
    title: "Pull request reviews",
    place: { repository: "acme/web", branch: "main" },
    provider: "claude",
    model: MODEL,
    permissionMode: "acceptEdits",
  },
  state: "idle",
  lines: turn({
    id: "c1",
    at: 3,
    ask: "when a pull request opens in acme/web, review it",
    tool: "mcp__automations__automate",
    answer: "I made an automation. It reviews each new pull request here.",
    automation: "c9a6acd7-afe5-448b-92d2-7dceb06a81a9",
    event: {
      act: "made",
      after: fields(
        {
          kind: "event",
          source: "github",
          event: "pull_request.opened",
          filter: { repository: "acme/web" },
        },
        {
          kind: "run",
          name: "Review new pull requests",
          prompt: "Review the pull request.",
          runner: "runner-fake-01",
          place: { repository: "acme/web", branch: "main" },
          result: "fresh_session",
          thread: EVENT_RECEIPT_ID,
          provider: "claude",
          model: MODEL,
          permissionMode: "acceptEdits",
          quiet: false,
          dailyCap: 24,
        },
      ),
    },
  }),
}

const deploy = {
  kind: "reminder",
  name: "Check the deploy",
  prompt: "Check the deploy",
  thread: REMINDER_RECEIPT_ID,
}
const REMINDER = "a7e4fab5-8dc3-4269-afb0-5bac9d4e6f87"

const reminder: FakeFixture = {
  id: REMINDER_RECEIPT_ID,
  start: {
    title: "Deploy checks",
    place: { repository: "example/race-timer", branch: "main" },
    provider: "claude",
    model: MODEL,
    permissionMode: "acceptEdits",
  },
  state: "idle",
  lines: [
    ...turn({
      id: "b1",
      at: 9,
      ask: "remind me to check the deploy every weekday at 9",
      tool: "mcp__automations__remind",
      answer: "Done. At 9:00 AM each weekday you get an alert and a line here.",
      automation: REMINDER,
      event: { act: "made", after: fields("0 9 * * 1-5", deploy) },
    }),
    ...turn({
      id: "b2",
      at: 3,
      ask: "make it evenings",
      tool: "mcp__automations__change",
      answer:
        "Moved it to 7:00 PM. It is the same reminder, so you still get one a day.",
      automation: REMINDER,
      event: {
        act: "changed",
        before: fields("0 9 * * 1-5", deploy),
        after: fields("0 19 * * 1-5", deploy),
      },
    }),
  ],
}

export const receiptThreads = [automation, onEvent, reminder]
