// The answer to a command of a thread.
import { z } from "zod"

import { type Receipt, receiptSchema } from "./commands"

import type { Expect, Proof } from "./schema"

/** The answer for a command that waits: its receipt comes later. */
export const heldAnswerSchema = z.looseObject({
  command: z.uuid(),
  state: z.literal("waiting"),
})
export type HeldAnswer = { command: string; state: "waiting" }

/** The answer to `POST /v1/threads/:thread/commands`: a receipt, or held. */
export const commandAnswerSchema = z.union([heldAnswerSchema, receiptSchema])
export type CommandAnswer = Receipt | HeldAnswer

// Each line fails tsc when a type and its schema differ.
export type MailboxProofs = [
  Expect<Proof<HeldAnswer, typeof heldAnswerSchema>>,
  Expect<Proof<CommandAnswer, typeof commandAnswerSchema>>,
]
