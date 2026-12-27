// The sentence reader of the fake runner (automations issue 12): `POST
// /v1/automations/draft`, as `runner/server/server.ts` serves it. No model
// reads here, so a few words pick the answer:
//
// - "remind me" gives a reminder.
// - "blog" gives a repository that the Mac does not have.
// - "pull request" gives an event, in the repository "example/web".
// - "sometime" gives a text with no time.
// - "slow" never answers, so the skeleton stays.
// - "away" answers as a hub with no line to the Mac.
import {
  automationDraftRequestSchema,
  noDraft,
  type AutomationDraft,
  type AutomationDraftAnswer,
} from "@jrnxf/tiller/chat/protocol"

import { problem, type FakeModule } from "./http"

const READ_MS = 900

export function fakeDraft(text: string, timeZone: string): AutomationDraft {
  const has = (words: string) => text.toLowerCase().includes(words)
  const cron = (rule: string) => ({
    kind: "time" as const,
    rule: { type: "cron" as const, cron: rule, timeZone },
  })
  if (has("remind me")) {
    return {
      fields: {
        kind: "reminder",
        name: "Water the plants",
        prompt: "Water the plants",
        trigger: cron("0 18 * * *"),
      },
      guesses: [{ field: "trigger", said: "every evening" }],
      unread: [],
    }
  }
  const run = {
    kind: "run" as const,
    name: "Fix failing tests",
    prompt: "Check for failing tests and open a PR with the fix",
  }
  if (has("pull request")) {
    return {
      fields: {
        kind: "run",
        name: "Review pull requests",
        prompt: "Review it",
        trigger: {
          kind: "event",
          source: "github",
          event: "pull_request.opened",
          filter: { repository: "example/web" },
        },
        place: { folder: "/home/user/web", repository: "example/web" },
      },
      guesses: [],
      unread: [],
    }
  }
  if (has("sometime")) return { fields: run, guesses: [], unread: [] }
  if (has("blog")) {
    return {
      fields: { ...run, trigger: cron("0 9 * * 1-5") },
      guesses: [{ field: "trigger", said: "morning" }],
      unread: [{ said: "in example/blog" }, { said: "with Opus" }],
    }
  }
  return {
    fields: {
      ...run,
      trigger: cron("0 9 * * 1-5"),
      place: { folder: "/home/user/web", repository: "example/web" },
    },
    guesses: [{ field: "trigger", said: "morning" }],
    unread: [],
  }
}

export const automationDraftModule: FakeModule = {
  name: "automation-draft",
  handle(request, url) {
    if (url.pathname !== "/v1/automations/draft" || request.method !== "POST") {
      return null
    }
    return read(request)
  },
}

async function read(request: Request): Promise<Response> {
  const body = automationDraftRequestSchema.safeParse(
    await request.json().catch(() => null),
  )
  if (!body.success) {
    return problem(400, "draft_invalid", "The body is not a sentence.")
  }
  const { text, timeZone } = body.data
  await new Promise<void>((resolve) => {
    if (/\bslow\b/i.test(text)) {
      request.signal.addEventListener("abort", () => resolve())
    } else setTimeout(resolve, READ_MS)
  })
  const answer: AutomationDraftAnswer = /\baway\b/i.test(text)
    ? noDraft("away")
    : { state: "read", draft: fakeDraft(text, timeZone) }
  return Response.json(answer)
}
