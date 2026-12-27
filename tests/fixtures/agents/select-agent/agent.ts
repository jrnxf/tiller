import { z } from "zod"

import { defineAgent, webhook } from "@/platform/define"

// The schema takes every event of the sender, also one that `select` drops, so
// an event of no interest is ignored and not rejected.
const eventBody = z.object({
  action: z.string().optional(),
  repository: z.string().optional(),
  conclusion: z.string().optional(),
})

// Started by a signed POST to /hooks/select-agent, for a failed check only.
// The secret comes from WEBHOOK_SECRET_SELECT_AGENT.
export default defineAgent({
  id: "select-agent",
  description: "An agent for the webhook tests. It starts for a failed check.",
  model: "claude-haiku-5-5",
  pool: "api",
  triggers: [
    webhook({
      eventHeader: "x-github-event",
      input: eventBody,
      select: ({ event, body, receivedAt }) => {
        const { action, repository, conclusion } = eventBody.parse(body)
        if (event !== "check_suite" || action !== "completed") return null
        if (conclusion !== "failure") return null
        return {
          repository: repository ?? null,
          receivedAt: receivedAt.toISOString(),
        }
      },
    }),
  ],
  tools: [],
  budget: { usdPerMonth: 5, atBudget: "queue" },
  limits: { maxTurns: 3 },
  title: ({ input }) =>
    `Check ${String((input as { repository?: unknown } | undefined)?.repository ?? "")}`.trim(),
  prompt: ({ input }) => `Handle this failed check: ${JSON.stringify(input)}`,
})
