import { z } from "zod"

import { defineAgent, defineTool, manual } from "@/platform/define"

// The fake runner plays tests/fixtures/sdk/echo-read.jsonl for this agent.
// That recording calls demo.read_note one time and ends with a text answer.
const readNote = defineTool({
  name: "demo.read_note",
  description: "Read a note by its name.",
  effect: "read",
  input: z.object({ name: z.string() }),
  handler: async (input) => `The note ${input.name}.`,
})

export default defineAgent({
  id: "echo",
  description: "An agent for the run tests. It reads one note.",
  // The tag color of the thread list. The other fixture agents keep the hash.
  color: 150,
  model: "claude-haiku-5-5",
  pool: "api",
  triggers: [manual({ input: { label: "Note name", required: true } })],
  tools: [readNote],
  budget: { usdPerMonth: 5, atBudget: "queue" },
  limits: { maxTurns: 4 },
  title: ({ input }) => `Echo ${String(input ?? "")}`.trim(),
  prompt: ({ input }) => `Read the note ${String(input ?? "")}.`,
})
