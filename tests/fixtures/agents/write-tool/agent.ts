import { z } from "zod"

import { defineAgent, defineTool, manual } from "@/platform/define"

// An agent for the ledger tests (spec 5.6). It has a write tool with a
// reconcile, a write tool without one, and a read tool. Each handler writes
// its call to `toolRuns`, so a test can prove that no call ran two times.

export type ToolRun = { tool: string; toolUseId: string; input: unknown }

/** Every handler call since the last reset, in order. */
export const toolRuns: ToolRun[] = []

/**
 * The notes that `notes.save` wrote, by the id of the call. The reconcile
 * reads it, as a real tool would ask the outside system.
 */
export const savedNotes = new Map<string, string>()

/**
 * Runs inside each handler after the call is in `toolRuns`. A test sets it
 * to hold a handler open, or to make it throw.
 */
export const hooks: { enter: ((run: ToolRun) => Promise<void>) | null } = {
  enter: null,
}

export function resetWriteTool(): void {
  toolRuns.length = 0
  savedNotes.clear()
  hooks.enter = null
}

async function enter(run: ToolRun): Promise<void> {
  toolRuns.push(run)
  await hooks.enter?.(run)
}

const saveNote = defineTool({
  name: "notes.save",
  description: "Saves a note.",
  effect: "write",
  input: z.object({ title: z.string() }),
  handler: async (input, context) => {
    const id = context.toolCall.id
    await enter({ tool: "notes.save", toolUseId: id, input })
    savedNotes.set(id, input.title)
    return `Saved the note ${input.title}.`
  },
  // The note store keeps the id of the call, so it can tell if the earlier
  // attempt took effect.
  reconcile: ({ toolCall }) => {
    const title = savedNotes.get(toolCall.id)
    return title === undefined ? null : `Saved the note ${title}.`
  },
})

const sendMail = defineTool({
  name: "mail.send",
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
    await enter({ tool: "mail.send", toolUseId: context.toolCall.id, input })
    return `Sent the mail to ${input.to}.`
  },
})

const readNote = defineTool({
  name: "notes.read",
  description: "Reads a note by its title.",
  effect: "read",
  input: z.object({ title: z.string() }),
  handler: async (input, context) => {
    await enter({ tool: "notes.read", toolUseId: context.toolCall.id, input })
    return `The note ${input.title}.`
  },
})

export default defineAgent({
  id: "write-tool",
  description: "An agent for the ledger tests. Its tools write.",
  model: "claude-haiku-5-5",
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  triggers: [manual({ input: { label: "Note", required: false } })],
  tools: [saveNote, sendMail, readNote],
  // The ledger tests call the tools straight, with no approval first.
  policy: { "notes.save": "auto", "mail.send": "auto" },
  limits: { maxTurns: 6 },
  title: () => "Write tool",
  prompt: () =>
    'Save a note titled "trip", and mail crew@example.com with the subject "trip".',
})
