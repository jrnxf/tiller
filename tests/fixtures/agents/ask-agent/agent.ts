import { z } from "zod"

import { defineAgent, defineTool, manual } from "@/platform/define"

// An agent with `ask` tools for the approval tests (spec 5.7). Its tools are
// the tools of the recordings ask-two and ask-three (scripts/record-sdk.ts).
// Each handler writes its call to `toolRuns`, so a test can prove that no
// call ran two times.

export type ToolRun = { tool: string; toolUseId: string; input: unknown }

/** Every handler call since the last reset, in order. */
export const toolRuns: ToolRun[] = []

const saveNote = defineTool({
  name: "demo.save_note",
  description: "Saves a note.",
  effect: "write",
  input: z.object({ title: z.string(), body: z.string() }),
  approval: (input) => ({
    question: `Save the note "${input.title}"?`,
    effect: "Writes a note to the notes of the owner.",
    fields: [{ label: "Title", value: input.title }],
    body: input.body,
  }),
  handler: async (input, context) => {
    toolRuns.push({ tool: "save_note", toolUseId: context.toolCall.id, input })
    return `Saved the note ${input.title}.`
  },
})

const sendMail = defineTool({
  name: "demo.send_mail",
  description: "Sends a mail.",
  effect: "write",
  input: z.object({ to: z.string(), subject: z.string() }),
  approval: (input) => ({
    question: `Send a mail to ${input.to}?`,
    effect: "Sends a mail that cannot be taken back.",
    fields: [
      { label: "To", value: input.to },
      { label: "Subject", value: input.subject },
    ],
  }),
  handler: async (input, context) => {
    toolRuns.push({ tool: "send_mail", toolUseId: context.toolCall.id, input })
    return `Sent the mail to ${input.to}.`
  },
})

// No approval view: the platform builds a plain one from the input.
const addEvent = defineTool({
  name: "demo.add_event",
  description: "Adds a calendar event.",
  effect: "write",
  input: z.object({ title: z.string(), date: z.string() }),
  handler: async (input, context) => {
    toolRuns.push({ tool: "add_event", toolUseId: context.toolCall.id, input })
    return `Added the event ${input.title}.`
  },
})

const readNote = defineTool({
  name: "demo.read_note",
  description: "Reads a note by its name.",
  effect: "read",
  input: z.object({ name: z.string() }),
  handler: async (input, context) => {
    toolRuns.push({ tool: "read_note", toolUseId: context.toolCall.id, input })
    return `The note ${input.name}.`
  },
})

/** The tools of the recordings defer-allow, ask-two and ask-three. */
export const askTools = [addEvent, readNote, saveNote, sendMail]

export default defineAgent({
  id: "ask-agent",
  description: "An agent for the approval tests. Its write tools ask first.",
  model: "claude-haiku-5-5",
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  // The input changes nothing here. The fake service of the browser tests
  // reads it to pick the recording that a run plays.
  triggers: [manual({ input: { label: "Recording", required: false } })],
  tools: askTools,
  limits: { maxTurns: 6 },
  title: () => "Ask agent",
  prompt: () =>
    'Save a note titled "trip" with the body "pack the tent", and mail crew@example.com with the subject "trip".',
})
