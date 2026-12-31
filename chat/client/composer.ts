// The composer of a protocol thread as plain data (thread screens spec 5.6,
// issue 02): what its controls do now, what its two picks show, the
// commands that it sends, and the messages on their way. The screen reads
// the stream, not the click (protocol rule 6): a pick shows the value of
// the latest `session` frame, and a sent message shows as pending until the
// stream returns it. Pure, so `bun test` covers it.
import {
  ENTRY_MAX_BYTES,
  knownAnchor,
  messageFits,
  notesProblem,
} from "../protocol"
import { CLAUDE_PROVIDER, modeName, modelNameIn, modelRows } from "./providers"
import { isSentDraft } from "./session-stream"
import { deviceZone } from "./time-zone"

import type {
  Anchor,
  AttachmentCapability,
  AttachmentRef,
  Command,
  DiffAnchor,
  Draft,
  Note,
  SendHow,
  SessionInfo,
  SessionOption,
} from "../protocol"
import type { ThreadEntry } from "./thread-log"

/** What the controls of the composer do now. */
export type ComposerControls = {
  /** The session takes no message: the field and Send are off. */
  off: boolean
  /** Why the field is off, from the `session` frame. */
  reason: string | null
  /** A turn runs, or waits for the owner. */
  busy: boolean
  /**
   * What Send does now. `start`: the message starts a turn. `queue`: it
   * waits in the queue. `steer`: it goes into the live turn. Null: Send is
   * off while the turn runs.
   */
  send: "start" | "queue" | "steer" | null
  /** "Send now" cuts the turn and sends (`how: "interrupt"`). */
  sendNow: boolean
  /** The stop button can show: a turn runs and the session can cancel it. */
  stop: boolean
  /** The kinds and the size limit of a file, or false for no files. */
  attachments:
    | false
    | { kinds: readonly ("image" | "file")[]; maxBytes: number }
}

export function composerControls(state: SessionInfo | null): ComposerControls {
  if (state === null) {
    return {
      off: true,
      reason: null,
      busy: false,
      send: null,
      sendNow: false,
      stop: false,
      attachments: false,
    }
  }
  const busy = state.state === "running" || state.state === "waiting"
  const can = state.can.send
  const reason =
    typeof state.reason === "string" && state.reason !== ""
      ? state.reason
      : null
  if (can === false) {
    return {
      off: true,
      reason,
      busy,
      send: null,
      sendNow: false,
      stop: busy && state.can.cancel,
      attachments: state.can.attachments,
    }
  }
  return {
    off: false,
    reason: null,
    busy,
    send: !busy ? "start" : can.whileBusy === "none" ? null : can.whileBusy,
    sendNow: busy && can.interrupt,
    stop: busy && state.can.cancel,
    attachments: state.can.attachments,
  }
}

/** The `how` of a message that Send writes, from `composerControls`. */
export function sendHowOf(send: ComposerControls["send"]): SendHow {
  return send === "steer" ? "steer" : "auto"
}

/** A choice of a pick. */
export type PickChoice = {
  value: string
  label: string
  /** What the choice does, under its name. */
  line?: string | undefined
}

/** What a pick shows: the value of the stream, and its choices. */
export type PickView = {
  /** The option id that `option.set` names. */
  option: string
  /** The second column of the model menu, when the model offers it. */
  effort?: PickView
  /** The value of the latest `session` frame. */
  value: string
  label: string
  choices: readonly PickChoice[]
  /**
   * A value that the owner picked and the stream has not returned yet. The
   * pick still shows `value`, with a sign that a change is on its way.
   */
  waiting: string | null
}

/** The picked value, while the stream does not show it yet. */
function waitingFor(sent: string | null, value: string): string | null {
  return sent === null || sent === value ? null : sent
}

function optionOf(
  state: SessionInfo | null,
  id: string,
): SessionOption | undefined {
  return state?.options.find((option) => option.id === id)
}

/**
 * The mode pick: the option `permissionMode` of the `session` frame, with
 * the names of `modeName` in `./providers`. Null when the frame has none.
 */
export function modePick(
  state: SessionInfo | null,
  sent: string | null = null,
): PickView | null {
  const option = optionOf(state, "permissionMode")
  if (option === undefined) return null
  const choices: PickChoice[] = option.choices.map(
    ({ value, label, line }) => ({
      value,
      label: modeName(value, label),
      line,
    }),
  )
  const current = choices.find(({ value }) => value === option.value)
  const label = current?.label ?? modeName(option.value)
  if (!current) choices.unshift({ value: option.value, label })
  return {
    option: option.id,
    value: option.value,
    label,
    choices,
    waiting: waitingFor(sent, option.value),
  }
}

/** The two columns share one trigger, but each sends its own option. */
export function withEffort(
  model: PickView,
  effort: SessionOption | undefined,
  sent: string | null = null,
): PickView {
  if (!effort) return model
  const label =
    effort.choices.find((c) => c.value === effort.value)?.label ?? effort.value
  return {
    ...model,
    label: effort.value ? `${model.label} · ${label}` : model.label,
    effort: {
      option: effort.id,
      value: effort.value,
      choices: effort.choices,
      label,
      waiting: waitingFor(sent, effort.value),
    },
  }
}

export function modelPick(
  state: SessionInfo | null,
  sent: string | null = null,
  sentEffort: string | null = null,
): PickView | null {
  const option = optionOf(state, "model")
  if (option === undefined) return null
  const choices = [...option.choices]
  // Older Claude runners sent just the current value.
  const effort = optionOf(state, "effort")
  if (
    !effort &&
    choices.length <= 1 &&
    (option.value === "" || option.value.startsWith("claude-"))
  ) {
    for (const model of CLAUDE_PROVIDER.models) {
      if (!choices.some((c) => c.value === model.value)) choices.push(model)
    }
  }
  const current = choices.find((c) => c.value === option.value)
  const label = modelNameIn(choices, option.value)
  if (!current) choices.unshift({ value: option.value, label })
  return withEffort(
    {
      option: option.id,
      value: option.value,
      label,
      choices: modelRows(choices, sent ?? option.value),
      waiting: waitingFor(sent, option.value),
    },
    effort,
    sentEffort,
  )
}

/** The names of the options that can wait for a new process. */
const PENDING_NAMES: Readonly<Record<string, string>> = {
  model: "model",
  mode: "mode",
  permissionMode: "mode",
  effort: "effort",
}

/**
 * The quiet line under the composer for the options of the summary that
 * wait for a new process (task turns issue 13, item 7), or null when none
 * waits. An option that the app does not know reads as "option".
 */
export function pendingLine(
  pending: readonly string[] | undefined,
): string | null {
  if (pending === undefined || pending.length === 0) return null
  const names = [
    ...new Set(pending.map((option) => PENDING_NAMES[option] ?? "option")),
  ]
  const last = names.at(-1) ?? "option"
  const list =
    names.length === 1 ? last : `${names.slice(0, -1).join(", ")} and ${last}`
  const verb = names.length === 1 ? "applies" : "apply"
  return `The new ${list} ${verb} with your next message.`
}

/** Makes an id: a UUID, as each command and draft takes. */
export type MakeId = () => string

const uuid: MakeId = () => crypto.randomUUID()

/** A note before the composer gives it its id. */
export type NewNote = { text: string; on: Anchor }

/**
 * The notes with a new note last. The composer gives it an id that no note
 * of the draft has (notes spec 5.2: "Unique in its message").
 */
export function addNote(
  notes: readonly Note[],
  note: NewNote,
  makeId: MakeId = uuid,
): readonly Note[] {
  let id = makeId()
  while (notes.some((n) => n.id === id)) id = makeId()
  return [...notes, { ...note, id }]
}

/** The notes with a new comment on the note `id`. */
export function editNote(
  notes: readonly Note[],
  id: string,
  text: string,
): readonly Note[] {
  return notes.map((n) => (n.id === id ? { ...n, text } : n))
}

/** The notes with no note `id`. */
export function removeNote(
  notes: readonly Note[],
  id: string,
): readonly Note[] {
  return notes.filter((n) => n.id !== id)
}

/**
 * The notes with each id once: a later note with a taken id drops. The
 * draft takes its notes through here, so a message never names one id
 * twice.
 */
export function uniqueNotes(notes: readonly Note[]): readonly Note[] {
  const seen = new Set<string>()
  return notes.filter((n) => {
    if (seen.has(n.id)) return false
    seen.add(n.id)
    return true
  })
}

/** What the composer holds when the owner sends. */
export type DraftParts = {
  text: string
  attachments: readonly AttachmentRef[]
  notes: readonly Note[]
}

/** True when the parts make no message: no text, no file and no note. */
export function draftEmpty(parts: DraftParts): boolean {
  return (
    parts.text.trim() === "" &&
    parts.attachments.length === 0 &&
    parts.notes.length === 0
  )
}

/**
 * The draft of a send, with a new id. An empty list stays out of the
 * draft, and each note id shows once.
 */
export function draftOf(parts: DraftParts, makeId: MakeId = uuid): Draft {
  const notes = uniqueNotes(parts.notes)
  return {
    id: makeId(),
    text: parts.text.trim(),
    ...(parts.attachments.length > 0
      ? { attachments: [...parts.attachments] }
      : {}),
    ...(notes.length > 0 ? { notes: [...notes] } : {}),
    ...deviceZone(),
  }
}

/**
 * Why the runner would refuse the draft for its notes, or null when they
 * fit. The app checks the limits of notes spec 5.2 before the send.
 */
export function draftProblem(draft: Draft): string | null {
  return notesProblem(draft)?.message ?? null
}

/** The name of the file that holds the words of a message over the entry limit. */
export const MESSAGE_FILE = "message.txt"

/** The words that stand in for a message whose words went up as a file. */
export const MESSAGE_FILE_TEXT = `The message is in the attached file ${MESSAGE_FILE}.`

/**
 * The draft that sends its words as the file `ref` (protocol issue 15): the
 * text says where the words are, and the file goes after the other files.
 */
export function fileDraft(draft: Draft, ref: AttachmentRef): Draft {
  return {
    ...draft,
    text: MESSAGE_FILE_TEXT,
    attachments: [...(draft.attachments ?? []), ref],
  }
}

/**
 * Why a draft is over the entry limit, and whether its words can go as a
 * file: the thread takes a file of that size, and the draft fits with the
 * file in place of its words. Null when the draft fits. The runner refuses
 * the same drafts (`messageFits`), so a draft that goes is never refused for
 * its size.
 */
export function largeDraft(
  draft: Draft,
  files:
    | (Pick<
        AttachmentCapability,
        "maxBytes" | "maxFiles" | "maxMessageBytes"
      > & {
        kinds: readonly AttachmentCapability["kinds"][number][]
      })
    | false,
): { message: string; asFile: boolean } | null {
  if (messageFits(draft)) return null
  // As the refusal of the runner: "the size limit of an entry, 64 KiB".
  const limit = `${ENTRY_MAX_BYTES / 1024} KiB`
  const bytes = new TextEncoder().encode(draft.text).length
  const held = draft.attachments ?? []
  if (files === false || !files.kinds.includes("file")) {
    return {
      message: `The message is over ${limit}, and this thread takes no files.`,
      asFile: false,
    }
  }
  if (files.maxFiles !== undefined && held.length >= files.maxFiles) {
    return {
      message: `The message is over ${limit}, and it holds the most files a message takes, ${files.maxFiles}.`,
      asFile: false,
    }
  }
  const heldBytes = held.reduce((sum, ref) => sum + ref.bytes, 0)
  if (
    bytes > files.maxBytes ||
    (files.maxMessageBytes !== undefined &&
      heldBytes + bytes > files.maxMessageBytes)
  ) {
    return {
      message: `The message is over ${limit}, and too large to send as a file.`,
      asFile: false,
    }
  }
  // A reference as long as one of the runner: the id is a hash of 64 characters.
  const probe: AttachmentRef = {
    id: "0".repeat(64),
    name: MESSAGE_FILE,
    kind: "file",
    bytes,
  }
  if (!messageFits(fileDraft(draft, probe))) {
    return {
      message: `The message with its notes is over ${limit}.`,
      asFile: false,
    }
  }
  return { message: `The message is over ${limit}.`, asFile: true }
}

/** The kind of a note as its chip shows it. */
export type NoteKind = "text" | "diff" | "page" | "other"

export function noteKind(note: Note): NoteKind {
  return knownAnchor(note.on)?.kind ?? "other"
}

/** The last part of a path. */
function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1) || path
}

/** The name of a stored text entry: an answer, a thinking or a tool output. */
function entryName(entry: ThreadEntry | undefined): string {
  // An entry out of the loaded range: older than the log on the screen.
  if (entry === undefined) return "Earlier message"
  const event = entry.event
  if (event.type === "tool.result") return "Tool output"
  if (event.type === "step.end") {
    return (event as { kind?: unknown }).kind === "thinking"
      ? "Thinking"
      : "Answer"
  }
  if (event.type === "user.message") return "Your message"
  return "Message"
}

/** The mark of a side of a diff: − for the old file, + for the new. */
function sideMark(side: DiffAnchor["side"]): string {
  return side === "old" ? "−" : "+"
}

/**
 * The lines of a diff anchor: `12` or `12-18` on the new side, `−12` or
 * `−12-18` on the old side, or `−4 to +3` for a range from a line of the
 * old file to a line of the new file. Removed line 2 and added line 2 are
 * two lines, so they get two names, as GitHub shows L2 and R2. A plain
 * number pair would read as a range back, as `4-3`.
 */
export function diffLineRange(on: DiffAnchor): string {
  if (on.startSide !== undefined && on.startSide !== on.side) {
    return `${sideMark(on.startSide)}${on.start} to ${sideMark(on.side)}${on.end}`
  }
  const mark = on.side === "old" ? sideMark("old") : ""
  return on.start === on.end
    ? `${mark}${on.start}`
    : `${mark}${on.start}-${on.end}`
}

/**
 * Where a note points, in a few words (notes spec 5.7): `main.ts:12-18`,
 * "Answer, turn 3", `#pricing h2`. A text note names its turn by its place
 * in `turns`. An entry out of the loaded range has no turn to name.
 */
export function notePlace(
  note: Note,
  log: {
    entries: readonly ThreadEntry[]
    turns: readonly { id: string }[]
  },
): string {
  const on = knownAnchor(note.on)
  switch (on?.kind) {
    case "text": {
      const entry = log.entries.find((e) => e.seq === on.seq)
      const index = log.turns.findIndex((t) => t.id === entry?.turn)
      const name = entryName(entry)
      return index === -1 ? name : `${name}, turn ${index + 1}`
    }
    case "diff":
      return `${baseName(on.file)}:${diffLineRange(on)}`
    case "page":
      return on.selector
    case undefined:
      return note.on.kind
  }
}

/**
 * The copy of the target of a note, as plain text. An anchor of a kind that
 * this reader does not know shows the copy field of a kind it knows, when it
 * has one (notes spec rule 3): `quote`, `label` or `lines`.
 */
export function noteCopy(anchor: Anchor): string {
  const on = knownAnchor(anchor)
  switch (on?.kind) {
    case "text":
      return on.quote
    case "diff":
      // The lines without their + and - marks.
      return on.lines.replaceAll(/^[+ -]/gm, "")
    case "page":
      // The place shows the selector already.
      return on.quote ?? on.label ?? ""
    case undefined: {
      const fields: Record<string, unknown> = anchor
      const lines =
        typeof fields.lines === "string"
          ? fields.lines.replaceAll(/^[+ -]/gm, "")
          : undefined
      const copy = [fields.quote, fields.label, lines].find(
        (value) => typeof value === "string" && value.trim() !== "",
      )
      return typeof copy === "string" ? copy : ""
    }
  }
}

/** The most words that a chip shows of a comment or a copy. */
const GIST_WORDS = 8

/**
 * The first words of the comment of a note, or of its copy when the
 * comment is empty (notes spec 5.7).
 */
export function noteGist(note: Note): string {
  const source = note.text.trim() === "" ? noteCopy(note.on) : note.text
  const words = source.split(/\s+/).filter((w) => w !== "")
  const gist = words.slice(0, GIST_WORDS).join(" ")
  return words.length > GIST_WORDS ? `${gist}…` : gist
}

/** `message.send` of a draft, with a new command id. */
export function sendCommand(
  thread: string,
  draft: Draft,
  how: SendHow,
  makeId: MakeId = uuid,
): Outgoing["command"] {
  return { type: "message.send", id: makeId(), thread, draft, how }
}

/** `option.set` of a pick. */
export function optionCommand(
  thread: string,
  option: string,
  value: string,
  makeId: MakeId = uuid,
): Command {
  return { type: "option.set", id: makeId(), thread, option, value }
}

/** `turn.cancel` of the turn that runs. */
export function cancelCommand(
  thread: string,
  turn: string,
  makeId: MakeId = uuid,
): Command {
  return { type: "turn.cancel", id: makeId(), thread, turn }
}

/** `queue.remove` of a queued message. */
export function removeCommand(
  thread: string,
  queued: string,
  makeId: MakeId = uuid,
): Command {
  return { type: "queue.remove", id: makeId(), thread, queued }
}

/** `queue.steer` of a queued message: it goes into the turn that runs. */
export function steerQueuedCommand(
  thread: string,
  queued: string,
  makeId: MakeId = uuid,
): Command {
  return { type: "queue.steer", id: makeId(), thread, queued }
}

/** A message that the owner sent, until the stream returns it. */
export type Outgoing = {
  /** The last command that carried it. */
  command: Command & { type: "message.send" }
  /**
   * `sending`: no receipt yet. `accepted`: the stream did not return it yet.
   * `held`: it waits on this device for the machine (`./saved/outbox.ts`),
   * and the delivery line says so. `refused`: the source refused it.
   */
  state: "sending" | "accepted" | "held" | "refused"
  /** The reason of a refusal, for the line under the message. */
  reason: string | null
  /**
   * The code of a refusal of the source. `git_command_unapproved` gives the
   * line "Review" on the Mac (runner spec 5.11).
   */
  code?: string | null
  /**
   * Where it shows until the stream returns it: as the next turn, in the
   * turn that runs, or in the queue (`sendPlace`). Unset: as pending, over
   * the composer.
   */
  place?: "turn" | "steer" | "queue" | undefined
}

/**
 * A retry of a refused message: the same draft in a new command. The same
 * command id gets the same refusal again (protocol rule 6).
 */
export function retryOutgoing(
  outgoing: Outgoing,
  makeId: MakeId = uuid,
): Outgoing {
  return {
    command: { ...outgoing.command, id: makeId() },
    state: "sending",
    reason: null,
    code: null,
  }
}

/**
 * True once the stream returned the message: as a `user.message` of its
 * draft (by its draft id, or by its text when the event has no id), as a
 * `steer` event with the draft id (runner queue), or in the queue of the
 * `session` frame.
 */
export function outgoingLanded(
  outgoing: Outgoing,
  entries: readonly ThreadEntry[],
  state: SessionInfo | null,
): boolean {
  const { draft } = outgoing.command
  if (state?.queued.some((queued) => queued.draftId === draft.id) === true) {
    return true
  }
  return entries.some(({ event }) => {
    if (event.type === "steer")
      return (event as { id?: unknown }).id === draft.id
    if (event.type !== "user.message") return false
    const { text, draftId } = event as { text?: unknown; draftId?: unknown }
    return (
      typeof text === "string" &&
      isSentDraft(draft, {
        text,
        ...(typeof draftId === "string" ? { draftId } : {}),
      })
    )
  })
}

/** The turn that a stop cancels: the last turn that runs. */
export function cancelTurnOf(
  turns: readonly { id: string; running: boolean }[],
): string | null {
  return turns.findLast((turn) => turn.running)?.id ?? null
}
