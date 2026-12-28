// The terminals of a thread (runner spec 5.17, thread screens 5.16). A
// terminal is a login shell of the owner in a PTY of the runner, in the
// folder of the thread's place. Only the socket of the runner serves these
// paths, under the version header, so no phone reaches a shell.
//
//   GET    /v1/terminals/:thread      the list
//   POST   /v1/terminals/:thread      a new terminal, with its size
//   GET    /v1/terminals/:thread/:id  SSE: the kept output, live output, exit
//   POST   /v1/terminals/:thread/:id  input
//   PUT    /v1/terminals/:thread/:id  the size
//   DELETE /v1/terminals/:thread/:id  ends the shell and drops the terminal
import { z } from "zod"

/** The most terminals that one thread holds at once. */
export const TERMINALS_PER_THREAD = 4

/**
 * The output that the runner keeps for each terminal, in UTF-16 code units,
 * so a reader that comes back sees the screen again. The front goes first.
 */
export const TERMINAL_KEEP_UNITS = 1_048_576

/** The longest input of one request, in UTF-16 code units: a large paste. */
export const TERMINAL_INPUT_MAX = 65_536

/**
 * The size of a terminal in cells: the body of `POST /v1/terminals/:thread`
 * and of `PUT /v1/terminals/:thread/:id`.
 */
export const terminalSizeSchema = z.looseObject({
  cols: z.number().int().min(2).max(500),
  rows: z.number().int().min(2).max(200),
})
export type TerminalSize = z.infer<typeof terminalSizeSchema>

/** The body of `POST /v1/terminals/:thread/:id`: text for the shell. */
export const terminalInputSchema = z.looseObject({
  data: z.string().min(1).max(TERMINAL_INPUT_MAX),
})

/**
 * One terminal of a thread. `exit` is the exit code once the shell ended
 * (128 plus the number of a signal that ended it), and null while it runs.
 */
export const terminalRowSchema = z.looseObject({
  id: z.string(),
  exit: z.number().int().nullable(),
})
export type TerminalRow = z.infer<typeof terminalRowSchema>

/** The answer of `GET /v1/terminals/:thread`, the oldest first. */
export const terminalListSchema = z.looseObject({
  terminals: z.array(terminalRowSchema),
})

/** The answer of `POST /v1/terminals/:thread`. */
export const terminalCreatedSchema = z.looseObject({ id: z.string() })

/**
 * A frame of `GET /v1/terminals/:thread/:id`. The SSE event name is its
 * `type`. The first `output` holds the kept output. `exit` is the last
 * frame, and the stream ends after it.
 */
export const terminalFrameSchema = z.discriminatedUnion("type", [
  z.looseObject({ type: z.literal("output"), data: z.string() }),
  z.looseObject({ type: z.literal("exit"), code: z.number().int() }),
])
export type TerminalFrame = z.infer<typeof terminalFrameSchema>
