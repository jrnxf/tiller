import { z } from "zod"

import { defineAgent, defineTool, manual } from "@/platform/define"

const echo = defineTool({
  name: "fixture.echo",
  description: "Return the text.",
  effect: "read",
  input: z.object({ text: z.string() }),
  handler: async (input) => input.text,
})

export default defineAgent({
  id: "fixture-agent",
  description: "A valid agent for the registry tests.",
  model: "haiku",
  pool: "api",
  triggers: [manual()],
  tools: [echo],
  budget: { usdPerMonth: 1, atBudget: "queue" },
  limits: { maxTurns: 5 },
  title: () => "Fixture",
  prompt: () => "Echo the text.",
})
