import { z } from "zod"

import { defineAgent, manual } from "@/platform/define"

// An agent whose passed run offers a handoff to pr-agent, for a UI check of
// the open offers. The fake service plays a recording that gives the result
// with a handoff task.
export default defineAgent({
  id: "handoff-agent",
  description: "An agent for the handoff offer. Its result offers a handoff.",
  model: "claude-haiku-5-5",
  pool: "api",
  triggers: [manual({ input: { label: "Task", required: false } })],
  tools: [],
  budget: { usdPerMonth: 5, atBudget: "queue" },
  limits: { maxTurns: 4 },
  result: z.object({
    sentence: z.string().min(1),
    label: z.string().optional(),
    handoff: z.object({ task: z.string().min(1) }).optional(),
  }),
  handoff: { agent: "pr-agent", label: "Open a PR" },
  title: () => "Handoff agent",
  prompt: () => "Find one fix and offer it.",
})
