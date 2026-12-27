import { z } from "zod"

import { defineAgent, webhook } from "@/platform/define"

// Started by a signed POST to /hooks/webhook-agent. The secret comes from
// WEBHOOK_SECRET_WEBHOOK_AGENT.
export default defineAgent({
  id: "webhook-agent",
  description: "An agent for the webhook tests. A signed request starts it.",
  model: "claude-haiku-5-5",
  pool: "api",
  triggers: [
    webhook({
      input: z.object({
        event: z.string().min(1),
        count: z.number().optional(),
      }),
    }),
  ],
  tools: [],
  budget: { usdPerMonth: 5, atBudget: "queue" },
  limits: { maxTurns: 3 },
  title: ({ input }) =>
    `Hook ${String((input as { event?: unknown } | undefined)?.event ?? "")}`.trim(),
  prompt: ({ input }) => `Handle this event: ${JSON.stringify(input)}`,
})
