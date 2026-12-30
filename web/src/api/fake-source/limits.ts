// The plan limits of the fake runner (more drivers issue 10, item 5):
// `GET /v1/limits`, as `runner/server/server.ts` serves it. The Claude 5h
// window is at 92%, so a fake Claude thread shows the composer line. The
// Codex weekly window has the highest weekly use, so the sidebar foot reads
// "41%" with no thread open, and "34%" on a Claude thread. Each reset time
// counts from the read.
import type { LimitsAnswer } from "@jrnxf/tiller/chat/protocol"

import type { FakeModule } from "./http"

const MINUTE = 60
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

export function fakeLimits(nowSeconds: number): LimitsAnswer {
  const at = Math.floor(nowSeconds)
  return {
    limits: [
      {
        provider: "claude",
        at,
        windows: [
          {
            window: "five_hour",
            label: "5h",
            utilization: 0.92,
            resetsAt: at + 42 * MINUTE,
            status: "allowed_warning",
          },
          {
            window: "seven_day",
            label: "Week",
            utilization: 0.34,
            resetsAt: at + 3 * DAY + 5 * HOUR,
            status: "allowed",
          },
        ],
      },
      {
        provider: "codex",
        at,
        windows: [
          {
            window: "five_hour",
            label: "5h",
            utilization: 0.5,
            resetsAt: at + 3 * HOUR,
            status: "allowed",
          },
          {
            window: "seven_day",
            label: "Week",
            utilization: 0.41,
            resetsAt: at + 4 * DAY + 2 * HOUR,
            status: "allowed",
          },
        ],
      },
    ],
  }
}

export const limitsModule: FakeModule = {
  name: "limits",
  handle(request, url) {
    if (url.pathname !== "/v1/limits" || request.method !== "GET") return null
    return Response.json(fakeLimits(Date.now() / 1000))
  },
}
