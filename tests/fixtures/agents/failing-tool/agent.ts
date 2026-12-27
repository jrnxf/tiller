import { z } from "zod"

import { defineAgent, defineTool, manual } from "@/platform/define"

/**
 * The note whose read fails. A test sets it before a run and sets it to null
 * before the retry, so the second try can pass.
 */
export const failOn: { note: string | null } = { note: "groceries" }

// The fake runner plays tests/fixtures/sdk/notes-plan.jsonl for this agent,
// with `runTools` on. That recording thinks (step 1), reads weekly-plan
// (step 2), writes a text (step 3) and reads groceries (step 4). So the run
// fails at step 4, and steps 1 to 3 are the ones that a retry reuses. A fork
// then plays echo-read.jsonl, which reads groceries and ends with a text. Its
// init tools are only this read tool, so the fake runner's check passes.
export const readNote = defineTool({
  name: "demo.read_note",
  description: "Read a note by its name. A read can fail.",
  effect: "read",
  input: z.object({ name: z.string() }),
  handler: async (input) => {
    if (input.name === failOn.note) {
      throw new Error(`The note store did not answer for ${input.name}.`)
    }
    return `The note ${input.name}.`
  },
})

export default defineAgent({
  id: "failing-tool",
  description: "An agent for the retry tests. Its tool fails on demand.",
  model: "claude-haiku-5-5",
  pool: "api",
  triggers: [manual({ input: { label: "Plan", required: false } })],
  tools: [readNote],
  budget: { usdPerMonth: 5, atBudget: "queue" },
  limits: { maxTurns: 6 },
  title: () => "Failing tool",
  prompt: ({ input }) => `Make the plan ${String(input ?? "")}.`.trim(),
})
