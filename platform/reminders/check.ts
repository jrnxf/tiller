// The rules of a reminder (reminders spec 4.1, 4.4 and 4.6). The remind tool,
// the API and the fire task all check a reminder here, so the three refuse
// the same things with the same words. Each message tells the caller what to
// change: a model reads it as a tool error, a person as an HTTP 400.

import type { Json } from "@jrnxf/tiller/chat/protocol"

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

/**
 * The limits of reminders (spec 4.6). They are guesses with no data behind
 * them, so each one is a constant here and a later change is cheap.
 */
export const reminderLimits = {
  /** Pending reminders of one agent: stops a loop from filling the queue. */
  pendingPerAgent: 20,
  /** How many wakes in a row a chain of runs can set. */
  chainDepth: 3,
  /** A wake that fires later than this after its time starts no run. */
  catchUpMs: 12 * 60 * MINUTE,
  /** The nearest fire time, from now. */
  minLeadMs: MINUTE,
  /** The farthest fire time, from now. */
  maxLeadMs: 366 * DAY,
  /** The note of a wake, in bytes of UTF-8: about 1,000 tokens. */
  noteBytes: 4096,
  /** The text, in characters: the cap of a push sentence (SPEC 5.12). */
  textChars: 200,
  /** The URL of a push, in characters. */
  urlChars: 2000,
} as const

/** A reminder that the rules refuse. The message says what to change. */
export class ReminderError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ReminderError"
  }
}

export type ReminderKind = "push" | "wake"

/** A reminder as a caller asks for it, before the check. */
export type ReminderRequest = {
  kind: ReminderKind
  fireAt: Date
  text: string
  /** Push only. */
  url?: string
  /** Wake only, and required there. */
  agentId?: string
  /** Wake only. */
  input?: Json
  /** Wake only. */
  note?: string
  /**
   * Wake only: the repository of the run, as "owner/name". Required when the
   * agent has a workspace and no fixed repository (M4 6.15).
   */
  repository?: string
}

/** A reminder that passed the check, in the form the store writes. */
export type CheckedReminder =
  | { kind: "push"; fireAt: Date; text: string; url: string | null }
  | {
      kind: "wake"
      fireAt: Date
      text: string
      agentId: string
      input: Json | null
      note: string | null
      repository: string | null
    }

/**
 * The reminder that started a run: the `reminderId` of a `reminder` trigger,
 * or undefined for any other run.
 */
export function reminderIdOf(trigger: {
  kind: string
  detail: Json | null
}): string | undefined {
  const { kind, detail } = trigger
  if (kind !== "reminder" || typeof detail !== "object" || detail === null) {
    return undefined
  }
  const id = Array.isArray(detail) ? undefined : detail.reminderId
  return typeof id === "string" ? id : undefined
}

/** Characters as Postgres counts them: code points, not UTF-16 units. */
function charCount(text: string): number {
  return [...text].length
}

/** Throws when the fire time is not 1 minute to 366 days from now. */
export function checkFireAt(fireAt: Date, now: Date): void {
  const lead = fireAt.getTime() - now.getTime()
  if (Number.isNaN(lead)) {
    throw new ReminderError("The time of the reminder is not a valid time.")
  }
  if (lead < reminderLimits.minLeadMs) {
    throw new ReminderError(
      "The time of the reminder must be at least 1 minute from now.",
    )
  }
  if (lead > reminderLimits.maxLeadMs) {
    throw new ReminderError(
      "The time of the reminder must be at most 366 days from now.",
    )
  }
}

function checkText(text: string): string {
  const trimmed = text.trim()
  if (trimmed === "") {
    throw new ReminderError("The text of the reminder must not be empty.")
  }
  // A text column of Postgres takes no NUL.
  if (trimmed.includes("\0")) {
    throw new ReminderError("The text of the reminder must not hold a NUL.")
  }
  const count = charCount(trimmed)
  if (count > reminderLimits.textChars) {
    throw new ReminderError(
      `The text of the reminder has ${count} characters. Shorten it to ${reminderLimits.textChars} or fewer.`,
    )
  }
  return trimmed
}

function checkUrl(url: string): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new ReminderError("The URL of the reminder is not a valid URL.")
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ReminderError("The URL of the reminder must use http or https.")
  }
  // The parsed form: a lower-case scheme and no space around it, as the
  // check of the table asks.
  const href = parsed.href
  if (href.length > reminderLimits.urlChars) {
    throw new ReminderError(
      `The URL of the reminder has ${href.length} characters. The cap is ${reminderLimits.urlChars}.`,
    )
  }
  return href
}

function checkNote(note: string | undefined): string | null {
  if (note === undefined || note.trim() === "") return null
  if (note.includes("\0")) {
    throw new ReminderError("The note of the reminder must not hold a NUL.")
  }
  const bytes = Buffer.byteLength(note, "utf8")
  if (bytes > reminderLimits.noteBytes) {
    throw new ReminderError(
      `The note has ${bytes} bytes, over the cap of ${reminderLimits.noteBytes}. Shorten it: write pointers such as a pull request number or a check name, not copied output.`,
    )
  }
  return note
}

/** What a wake asks of its agent. */
export type WakeRequest = Pick<ReminderRequest, "input" | "repository"> & {
  agentId: string
}

/**
 * Checks a wake against its agent, and returns the input and the repository to
 * store. Throws ReminderError.
 */
export type CheckWake = (wake: WakeRequest) => {
  input: Json | null
  repository: string | null
}

/**
 * Checks a reminder against the rules of spec 4.1 and 4.4: the time, the
 * text, the URL, the note, the agent, its input and its repository. Throws ReminderError.
 * The caps of spec 4.6 need the database, so the store checks them.
 */
export function checkReminder(
  request: ReminderRequest,
  context: {
    now: Date
    /** The check of a wake. With none, a wake is refused. */
    checkWake?: CheckWake
  },
): CheckedReminder {
  checkFireAt(request.fireAt, context.now)
  const text = checkText(request.text)
  if (request.kind === "push") {
    if (
      request.agentId !== undefined ||
      request.input !== undefined ||
      request.note !== undefined ||
      request.repository !== undefined
    ) {
      throw new ReminderError(
        "A push takes no agent, input, note or repository. Leave them out, or set a wake.",
      )
    }
    return {
      kind: "push",
      fireAt: request.fireAt,
      text,
      url: request.url === undefined ? null : checkUrl(request.url),
    }
  }
  if (request.kind !== "wake") {
    throw new ReminderError('The kind of a reminder is "push" or "wake".')
  }
  if (request.url !== undefined) {
    throw new ReminderError("A wake takes no URL. Leave it out.")
  }
  if (request.agentId === undefined || request.agentId === "") {
    throw new ReminderError("A wake needs the agent to start.")
  }
  const note = checkNote(request.note)
  if (context.checkWake === undefined) {
    throw new ReminderError("The agents in code are removed.")
  }
  const { input, repository } = context.checkWake({
    agentId: request.agentId,
    input: request.input,
    repository: request.repository,
  })
  return {
    kind: "wake",
    fireAt: request.fireAt,
    text,
    agentId: request.agentId,
    input,
    note,
    repository,
  }
}
