import { z } from "zod"

import { defineAgent, defineTool, manual } from "@/platform/define"

// An agent whose tool takes long. The fake runner runs no handler, so the
// wait comes from the delay of the recording (tests/fixtures/sdk/echo-read
// calls demo.read_note one time). A test cancels the run during that call.
const readNote = defineTool({
  name: "demo.read_note",
  description: "Read a note by its name. The read takes a long time.",
  effect: "read",
  input: z.object({ name: z.string() }),
  handler: async (input) => {
    await new Promise((resolve) => setTimeout(resolve, 60_000))
    return `The note ${input.name}.`
  },
})

export default defineAgent({
  id: "slow-tool",
  description: "An agent for the cancel tests. Its tool takes long.",
  model: "claude-haiku-5-5",
  pool: "api",
  triggers: [manual()],
  tools: [readNote],
  budget: { usdPerMonth: 5, atBudget: "queue" },
  limits: { maxTurns: 4 },
  title: () => "Slow tool",
  prompt: () => "Read the note called plan.",
})
