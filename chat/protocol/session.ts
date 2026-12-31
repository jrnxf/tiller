// The session seam: what a host gives the chat. A host gives one
// `SessionSource`, and only `subscribe` is required. A host with only
// `subscribe` gets a read-only viewer.
//
// The rules:
// - One call gives history, then live frames, from a cursor. A first load,
//   a join and a reconnect are one code path.
// - A missing function hides its control. The `can` field of the `session`
//   frame turns a control off now, with a reason in the state.
// - The stream is the truth for a sent message: `send` returns nothing that
//   the page shows. The stream gives the message back as a `user.message`
//   event, or as a queued draft in the `session` frame.
import type { AttachmentRef } from "./events"

/**
 * A place in the history. Only the host reads it: the page keeps the last
 * one it saw and gives it back to `subscribe`.
 */
export type Cursor = string

/**
 * The state of the session as a whole.
 * - idle: no turn runs, and a message can start one.
 * - running: a turn runs.
 * - waiting: a turn waits for an answer, as of an approval.
 * - ended: the session takes no more messages.
 * - failed: the last turn failed. `reason` says why, and `retry` (when the
 *   host has it) starts it again.
 */
export type SessionState = "idle" | "running" | "waiting" | "ended" | "failed"

/** What the session can do now. A control that is off says why in `state`. */
export type Capabilities = {
  /**
   * `whileBusy`: what a message does while a turn runs. `none`: it waits
   * for the end of the turn. `queue`: it goes to the queue list. `steer`: it
   * goes into the live turn. `interrupt`: the page can send it now, and cut
   * the turn.
   */
  send: false | { whileBusy: "none" | "queue" | "steer"; interrupt: boolean }
  cancel: boolean
  approvals: boolean
  attachments: false | AttachmentCapability
  /**
   * The thread takes `thread.branch` for a message with `branchable`. Unset
   * from an older runner, and for an agent that cannot branch.
   */
  branch?: boolean | undefined
}

/**
 * The files that a session takes. `maxBytes` is the limit of one file. A
 * runner names its other limits too (runner spec 5.15): one image, the
 * bytes of one message, and the files of one message.
 */
export type AttachmentCapability = {
  kinds: ("image" | "file")[]
  maxBytes: number
  maxImageBytes?: number
  maxMessageBytes?: number
  maxFiles?: number
}

/** One option of the session, such as the model or the effort. */
export type SessionOption = {
  id: string
  label: string
  value: string
  /**
   * `line`: what the choice does, in one short sentence. Unset from a runner
   * before this field, and for a choice that needs none.
   */
  choices: { value: string; label: string; line?: string | undefined }[]
}

/** The name of an effort: "High". Only `xhigh` needs a name of its own. */
export function effortName(effort: string): string {
  if (effort === "xhigh") return "Extra high"
  return `${effort.charAt(0).toUpperCase()}${effort.slice(1)}`
}

/**
 * The effort of the current model, before or after thread creation. Like
 * the default model, "" leaves the choice to the agent when the provider
 * names no default. Never carry an unsupported value to another model.
 */
export function effortOption(
  model: { efforts?: readonly string[]; defaultEffort?: string } | undefined,
  effort?: string,
): SessionOption | undefined {
  const levels = model?.efforts
  if (!levels?.length) return undefined
  const fallback = levels.find((level) => level === model?.defaultEffort) ?? ""
  const choices = levels.map((value) => ({
    value,
    label: effortName(value),
  }))
  if (!fallback) choices.unshift({ value: "", label: "Default" })
  return {
    id: "effort",
    label: "Effort",
    value: effort && levels.includes(effort) ? effort : fallback,
    choices,
  }
}

/**
 * A part of the stored text of one entry: `step.end.text` or
 * `tool.result.output` (notes spec 5.3). The offsets are UTF-16 offsets in
 * that text, which never changes.
 */
export type TextAnchor = {
  kind: "text"
  /** The seq of the entry that holds the text. */
  seq: number
  start: number
  end: number
  /** The selected text. */
  quote: string
  /** Up to 32 characters before and after the quote. */
  prefix: string
  suffix: string
}

/** Lines of a diff, with a side for each end of the range (notes spec 5.4). */
export type DiffAnchor = {
  kind: "diff"
  /** The path of the file on the side of the end line. */
  file: string
  /** The side of the end line. */
  side: "old" | "new"
  /** The side of the start line. Set only when it differs from `side`. */
  startSide?: "old" | "new"
  /** A line of the `startSide` file (or of `side` when unset). */
  start: number
  /** A line of the `side` file. */
  end: number
  /** The tool entry of the diff, or the commit of a branch diff. */
  source: { seq: number } | { commit: string }
  /** The selected lines as diff text, with + and - marks. */
  lines: string
}

/** A part of an agent page or a diagram (notes spec 5.5). */
export type PageAnchor = {
  kind: "page"
  /** An agent page by its attachment, or the fenced block of a diagram. */
  page: { attachment: string } | { seq: number; block: number }
  /** A CSS selector of the element, from the page layer. */
  selector: string
  /** The tag of the element, lower case. */
  tag: string
  /** A text pick: the quote and its context. */
  quote?: string
  prefix?: string
  suffix?: string
  /** An element pick: the first 120 characters of the element text. */
  label?: string
  /** A group pick: the selectors of the other elements. */
  more?: string[]
}

/**
 * An anchor of a kind that this reader does not know. A reader keeps it and
 * shows the note with its text (notes spec rule 3).
 */
export type OtherAnchor = { kind: string }

/** What a note points at. Each kind keeps a copy of its target. */
export type Anchor = TextAnchor | DiffAnchor | PageAnchor | OtherAnchor

/** The anchor kinds that this reader knows. */
export const ANCHOR_KINDS = ["text", "diff", "page"] as const

/**
 * The owner's comment on one part of the output (notes spec 5.2). A note
 * never needs its target to be read: the anchor holds a copy.
 */
export type Note = {
  /** Made by the app. Unique in its message. */
  id: string
  /** The owner's comment. It may be empty. */
  text: string
  on: Anchor
}

/** The limits of the notes of one message (notes spec 5.2 to 5.5). */
export const NOTE_LIMITS = {
  notes: 200,
  comment: 8_000,
  textQuote: 8_000,
  context: 32,
  diffLines: 32_000,
  pageQuote: 500,
  pageLabel: 120,
  pageMore: 50,
} as const

/**
 * The size limit of one entry of the log, in bytes of UTF-8 JSON (thread
 * protocol 5.15).
 */
export const ENTRY_MAX_BYTES = 65_536

/**
 * The request header by which a reader of `GET /v1/threads/:thread/events`
 * asks a runner for the slash command list only when it changes,
 * with the value `COMMANDS_ON_CHANGE`. A reader that does not send it gets
 * the list in each session frame (runner issue 55, protocol issue 18).
 */
export const COMMANDS_HEADER = "Session-Commands"
export const COMMANDS_ON_CHANGE = "changes"

/** The room for the fields that the runner adds to a `user.message`. */
const MESSAGE_MARGIN_BYTES = 1_024

/**
 * Whether the `user.message` of a draft fits the entry limit. It counts the
 * text, the notes and the attachment references, plus a margin for the
 * fields that the runner adds. The app and the runner both call it, so they
 * never disagree (thread protocol issue 08).
 */
export function messageFits(draft: Draft): boolean {
  const message = {
    type: "user.message",
    text: draft.text,
    draftId: draft.id,
    ...(draft.attachments ? { attachments: draft.attachments } : {}),
    ...(draft.notes ? { notes: draft.notes } : {}),
    ...(draft.timeZone ? { timeZone: draft.timeZone } : {}),
  }
  const bytes = new TextEncoder().encode(JSON.stringify(message)).length
  return bytes + MESSAGE_MARGIN_BYTES <= ENTRY_MAX_BYTES
}

/** The refusal codes of a draft whose notes break a limit (notes spec 5.2). */
export const NOTE_REFUSAL = {
  /** Too many notes, a long comment, a copy over its cap, or one id twice. */
  overLimit: "notes_over_limit",
  /** The `user.message` with its notes is over the entry limit. */
  tooLarge: "message_too_large",
} as const

export type NoteProblem = {
  code: (typeof NOTE_REFUSAL)[keyof typeof NOTE_REFUSAL]
  message: string
}

/**
 * The anchor as one of the kinds that this reader knows, or undefined. The
 * schema gives a known kind its whole shape, and any other kind the loose
 * fallback, so the kind alone tells them apart.
 */
export function knownAnchor(
  on: Anchor,
): TextAnchor | DiffAnchor | PageAnchor | undefined {
  const kinds: readonly string[] = ANCHOR_KINDS
  return kinds.includes(on.kind)
    ? (on as TextAnchor | DiffAnchor | PageAnchor)
    : undefined
}

function over(value: string | undefined, max: number): boolean {
  return value !== undefined && value.length > max
}

function copyProblem(on: Anchor): string | undefined {
  const anchor = knownAnchor(on)
  const { context } = NOTE_LIMITS
  switch (anchor?.kind) {
    case undefined:
      return undefined
    case "text":
      if (over(anchor.quote, NOTE_LIMITS.textQuote)) {
        return `the quote is over ${NOTE_LIMITS.textQuote} characters`
      }
      if (over(anchor.prefix, context) || over(anchor.suffix, context)) {
        return `the text around the quote is over ${context} characters`
      }
      return undefined
    case "diff":
      if (over(anchor.lines, NOTE_LIMITS.diffLines)) {
        return `the lines are over ${NOTE_LIMITS.diffLines} characters`
      }
      return undefined
    case "page":
      if (over(anchor.quote, NOTE_LIMITS.pageQuote)) {
        return `the quote is over ${NOTE_LIMITS.pageQuote} characters`
      }
      if (over(anchor.prefix, context) || over(anchor.suffix, context)) {
        return `the text around the quote is over ${context} characters`
      }
      if (over(anchor.label, NOTE_LIMITS.pageLabel)) {
        return `the label is over ${NOTE_LIMITS.pageLabel} characters`
      }
      if ((anchor.more?.length ?? 0) > NOTE_LIMITS.pageMore) {
        return `the pick has over ${NOTE_LIMITS.pageMore} other elements`
      }
      return undefined
  }
}

function overLimit(message: string): NoteProblem {
  return { code: NOTE_REFUSAL.overLimit, message }
}

/**
 * Why the notes of a draft break a limit, or undefined when they fit. The
 * app checks them before the send, and the runner again when it takes the
 * message (notes spec 5.2). A draft with no notes passes: thread protocol
 * issue 08 checks the size of every message.
 */
export function notesProblem(draft: Draft): NoteProblem | undefined {
  const { notes } = draft
  if (notes === undefined || notes.length === 0) return undefined
  if (notes.length > NOTE_LIMITS.notes) {
    return overLimit(
      `The message has ${notes.length} notes, and the limit is ${NOTE_LIMITS.notes}.`,
    )
  }
  // A reader may key a note on its id, so one draft holds each id once. The
  // app makes the ids (`addNote`), but another client may not. The refusal
  // names the places only: an id has no length cap, and the receipt keeps
  // the text.
  const firstOf = new Map<string, number>()
  for (const [index, note] of notes.entries()) {
    const first = firstOf.get(note.id)
    if (first !== undefined) {
      return overLimit(`Note ${index + 1} has the id of note ${first + 1}.`)
    }
    firstOf.set(note.id, index)
    if (note.text.length > NOTE_LIMITS.comment) {
      return overLimit(
        `Note ${index + 1}: the comment is over ${NOTE_LIMITS.comment} characters.`,
      )
    }
    const problem = copyProblem(note.on)
    if (problem !== undefined) {
      return overLimit(`Note ${index + 1}: ${problem}.`)
    }
  }
  if (!messageFits(draft)) {
    return {
      code: NOTE_REFUSAL.tooLarge,
      message: `The message with its notes is over ${ENTRY_MAX_BYTES / 1024} KB.`,
    }
  }
  return undefined
}

/** A message that the page sends. The page makes its id. */
export type Draft = {
  id: string
  text: string
  attachments?: AttachmentRef[]
  /** The owner's notes on parts of the output (notes spec 5.2). */
  notes?: Note[]
  /**
   * The IANA time zone of the device that sent the message (automations spec
   * 5.12). "Every weekday at 9" in a message means 9 in this zone. An older
   * app leaves it out, and so does each sender that is no device.
   */
  timeZone?: string
}

/**
 * The options that one message gives to its turn, in place of those of the
 * thread. The thread keeps its own for the next turn. A model with no
 * effort runs at the default effort of the model.
 */
export type TurnOptions = {
  model?: string
  effort?: string
  permissionMode?: string
}

/**
 * How the turn of a message starts, when it does not start as the turns of
 * its thread do (thread protocol spec 5.2). A run of an automation sets it.
 */
export type TurnSetup = {
  /**
   * `fresh`: the turn starts a new session of the provider, so the agent
   * sees no turn before it. The log of the thread goes on, and a later
   * message goes on in the new session.
   */
  session?: "fresh"
  options?: TurnOptions
}

/**
 * A message that waits for its turn. It is not in the transcript and has no
 * cursor, so each `session` frame gives the whole list.
 *
 * When a turn takes a queued draft, the page shows it as sending until its
 * `user.message` comes, if that message names it by `queuedId`. So send the
 * `session` frame that drops it from the queue with the state of that turn
 * (`running` or `waiting`). A message with no `queuedId`, or a `session`
 * frame in which no turn runs, ends the wait. A draft that leaves the queue
 * in such a frame was removed. A host that leaves out `queuedId` gets the
 * wait ended at its next user message.
 */
export type QueuedDraft = {
  id: string
  text: string
  /** When the message joined the queue, in ms since the epoch. */
  at?: number
  /**
   * The last `seq` of the thread's log when the message joined the queue. A
   * runner compares it with the `seq` of an entry, never with a clock, so a
   * clock step does not change which came first.
   */
  logSeq?: number
  /** The sender of a notice while it waits for its turn. */
  from?: MessageFrom
  /** The id of the draft that the page sent, when the host keeps it. */
  draftId?: string
  attachments?: AttachmentRef[]
  notes?: Note[]
  timeZone?: string
} & TurnSetup

/**
 * A message of the user in the transcript. `draftId` is the id of the draft
 * that the page sent. A host that cannot give it back leaves it out, and the
 * page matches the sent draft by its text.
 *
 * `queuedId` is the id of the queued draft (in `queued` of the `session`
 * frame) that a turn took for this message. Leave it out for a message that
 * did not come from the queue. With it, the page tells a queued draft that a
 * turn took from one that was removed on another device.
 *
 * `command` is the id of the command that sent the message (thread protocol
 * spec 5.2). A host run has none.
 *
 * `from` says who sent a message that is not the owner's words: another thread
 * or the watch of a pull request (tools for threads spec 5.8), or an automation
 * (automations spec 5.4). A message with `from` shows as a notice, never as a
 * message of the owner. One kind is the owner's words: `device`, a message that
 * the owner sent through the door from one of their devices. A screen shows it
 * as the owner's message, with the device ("From your phone").
 *
 * `session` and `options` are those of the command, so a retry and a restart
 * start the turn the same way.
 *
 * `branchable`: the agent keeps the exact point of the message, so a new
 * thread can start before it (`thread.branch`). A message from before this
 * field and one that went into a running turn have none.
 */
export type UserMessageEvent = {
  type: "user.message"
  text: string
  draftId?: string
  queuedId?: string
  attachments?: AttachmentRef[]
  notes?: Note[]
  timeZone?: string
  command?: string
  from?: MessageFrom
  branchable?: boolean | undefined
} & TurnSetup

/** A message that a tool of another thread sent. */
export type ThreadFrom = {
  kind: "thread"
  /** The id of the thread that sent it. */
  thread: string
  /** The tool call of that thread that sent it. */
  toolUseId: string
}

/** A message that the watch of a pull request sent. */
export type WatchFrom = {
  kind: "watch"
  /** The repository, as `owner/name`. */
  repository: string
  number: number
}

/**
 * A message of the owner that came through the door from one of their
 * devices. The door writes it from the credential of
 * the command, so a client cannot claim another device. A command that
 * comes to the runner on its own socket has none: it came from the Mac.
 */
export type DeviceFrom = {
  kind: "device"
  /** The id of the credential of the device. */
  device: string
  /** The name of the device, such as "Safari on iPhone". */
  name: string
  /**
   * The kind of client: `browser`, `mac-app` or `phone-app` today (sign-in
   * spec). Any text passes, so a newer client breaks no reader.
   */
  client: string
}

/**
 * A message that the runner sent for a run of an automation (automations
 * spec 5.4). No person sent it, so it is not the owner's words.
 */
export type AutomationFrom = {
  kind: "automation"
  /** The id of the automation. */
  automation: string
  /** The name of the automation when the run started. */
  name: string
  /** The id of the run. */
  run: string
  /**
   * The run may end with no word to the owner (automations spec 5.7). The
   * runner then serves the agent the tool that says so.
   */
  quiet?: boolean
}

/**
 * A `from` of a kind that this reader does not know, from a newer runner.
 * The reader keeps it and shows a plain notice (rule 7). A reader older
 * than the `device` kind shows a device message so too: the accepted cost
 * of rule 7.
 */
export type OtherFrom = { kind: string }

/**
 * Who sent a message that is not the owner's words. The one exception is
 * `DeviceFrom`: the owner's words, sent from a device through the door.
 */
export type MessageFrom =
  | ThreadFrom
  | WatchFrom
  | DeviceFrom
  | AutomationFrom
  | OtherFrom

export function isThreadFrom(from: MessageFrom): from is ThreadFrom {
  return from.kind === "thread" && "thread" in from && "toolUseId" in from
}

export function isWatchFrom(from: MessageFrom): from is WatchFrom {
  return from.kind === "watch" && "repository" in from && "number" in from
}

export function isAutomationFrom(from: MessageFrom): from is AutomationFrom {
  return (
    from.kind === "automation" &&
    "automation" in from &&
    "name" in from &&
    "run" in from
  )
}

/** A device message is the owner's message. Show it so, with the device. */
export function isDeviceFrom(from: MessageFrom): from is DeviceFrom {
  return (
    from.kind === "device" &&
    "device" in from &&
    "name" in from &&
    "client" in from
  )
}

/**
 * One changed file of the place of a thread (thread protocol spec 5.3).
 * A mark that is not set is left out, so a later mark is one more optional
 * field.
 */
export type PlaceFile = {
  /** The path from the root of the work tree, with `/`. */
  path: string
  /** Lines added and removed. 0 and 0 for a file with `binary` or `uncounted`. */
  added: number
  removed: number
  /** The file is not in the commit that the list compares against. */
  new?: true
  /** The file is gone from the work tree. */
  deleted?: true
  /** A binary file: git counts no lines in it. */
  binary?: true
  /**
   * A file whose lines the runner did not count, new or not. For example: it
   * or its old copy is over 8MB, it is past the byte budget of one read, the
   * runner cannot read it or search its folder, the runner cannot pass its
   * name to git, the read names too many files for one git call, or the file
   * has a committed change that the work tree diff does not show. A later
   * read counts a file that was past the budget.
   */
  uncounted?: true
  /**
   * The branch view only: the work tree differs from `HEAD` for this file.
   * A file of the branch view with no mark is all committed.
   */
  uncommitted?: true
  /**
   * The name is not valid UTF-8, starts with `"` or holds a control byte,
   * and `path` is the name as git quotes it (`"n\376"`, as
   * `core.quotePath=true` prints it).
   */
  unreadable?: true
  /**
   * The runner cannot search the folder of the file (mode 000 or 644), so
   * it cannot compare the file or open it, and the work tree state is
   * unknown. With `uncounted`. When the index holds the file as in HEAD,
   * the branch row gets no `uncommitted` mark for it. When the index lacks
   * it (a staged removal) or holds a staged edit, the branch row keeps
   * that mark.
   */
  unsearchable?: true
  /**
   * With `unsearchable`: `HEAD` holds the file and the index lacks it (a
   * staged removal, such as the source of a `git mv` out of the folder).
   * The next commit removes the file, whatever the work tree holds, as
   * `git commit` does. An owner commit can take it.
   */
  stagedRemoval?: true
  /**
   * With `new`: the deleted row of this list that the file came from, and
   * the lines of the diff between the two. The deleted row stays in the list,
   * and `added` still counts the whole new file. The mark can be absent from
   * a list for a moved file: then the diff of the file tells of it.
   */
  moved?: { from: string; added: number; removed: number }
}

/**
 * The files of one view, sorted by path, at most 200 (`PLACE_FILES_CAP`).
 * `more` counts the files past the cap.
 */
export type PlaceFileList = { files: PlaceFile[]; more: number }

/**
 * The changes of the work tree of a thread, read by the runner from git. A
 * view is one field: a later view (such as the last turn) is one more
 * optional field, and an old reader ignores it.
 * - uncommitted: the work tree against `HEAD`, with untracked files.
 * - branch: the work tree against the merge-base of `HEAD` with the base
 *   branch, so a commit does not empty it. `base` names that branch, and
 *   `commits` counts the commits since that merge-base, pushed or not. Left
 *   out when the place has no base branch: the two views would be the same.
 * - ahead: the commits that wait for a push: those of the current branch
 *   that its remote branch does not have, or, with no remote branch, those
 *   since the merge-base with the base branch.
 * - filtered: the changed paths that have a git filter, which an owner
 *   commit refuses (owner git spec 5.2). Only paths of the listed files of
 *   the `uncommitted` view, so it never holds more than `PLACE_FILES_CAP`
 *   paths.
 * - head: the full id of `HEAD`. Each git command of the owner sends it back.
 * - current: the short name of the current branch, such as `feat/zones`.
 *   Left out on a detached `HEAD`.
 * - operation: what git is in the middle of, in the words of the owner:
 *   `merge`, `rebase`, `cherry-pick`, `revert` or `git am`. Git refuses to
 *   switch the branch until it ends, and the runner refuses a commit.
 * - rebasing: the short name of the branch that a rebase moves, such as
 *   `feat/zones`. `HEAD` is detached until the rebase ends, so there is no
 *   `current` then.
 * - unborn: the current branch has no commit yet, as in a new repository or
 *   after `git switch --orphan`.
 * - offGithub: the `origin` remote is missing or not on github.com, so the
 *   runner refuses each push and pull request. A runner from before this
 *   field leaves it out, and the app then offers both steps.
 * - linked: the place is a linked git worktree, not the main checkout.
 *
 * The runner leaves `ahead` and `head` out on the base branch, on a detached
 * `HEAD`, before the first commit, and when it has no owner git. Then the
 * app shows no git step.
 */
export type PlaceChanges = {
  uncommitted: PlaceFileList
  branch?: PlaceFileList & { base: string; commits?: number }
  ahead?: number
  filtered?: string[]
  head?: string
  current?: string
  operation?: string
  rebasing?: string
  unborn?: true
  offGithub?: true
  linked?: true
}

/**
 * Why the last read of the changes failed, while no read since has
 * succeeded (thread protocol spec 5.3). With a list in `changes`, the list
 * is the last good read and may be old. With `"reading"`, no read has
 * succeeded yet.
 * - reason: one plain sentence on what git refused, such as "A filter driver
 *   name in the git config is not UTF-8." Never a stack.
 * - retryAt: when the runner reads again at the latest, in ms since the
 *   epoch. A change of the work tree can read sooner.
 */
export type ChangesError = { reason: string; retryAt: number }

/** The two views of `PlaceChanges`. */
export type ChangesView = "uncommitted" | "branch"

/**
 * The diff of one changed file (`GET /v1/threads/:thread/diff`, thread
 * protocol spec 5.32).
 * - path: the path as asked, as the list of the view names it.
 * - from: the path of the deleted file that this new file was, when the
 *   runner pairs the two. The diff is then against that file. The list still
 *   holds both.
 * - state: `text` has a `diff`. `binary`, `too_large` and `unreadable` have
 *   none.
 * - diff: the hunks of a unified diff, with 3 lines of context. It starts at
 *   the first `@@` line: there is no `diff --git`, `---` or `+++` line. Empty
 *   when no line changed, such as a new mode or a new empty file.
 * - key: changes when the content of the diff changes.
 * - commit: the commit that the view compares against. `HEAD`, or the
 *   merge-base for `branch`.
 * - head: `HEAD` at the read. In a repository with no commit, both are the id
 *   of the empty tree.
 * - cut: `diff` holds only the start.
 */
export type FileDiff = {
  path: string
  from?: string
  state: "text" | "binary" | "too_large" | "unreadable"
  diff?: string
  key: string
  commit: string
  head: string
  cut: boolean
}

/** The most files of one view of `PlaceChanges`. */
export const PLACE_FILES_CAP = 200

/**
 * One row of the slash menu: a command or a skill that the agent of the
 * thread takes as `/name` at the start of a message. The agent expands it
 * itself, so a pick only puts `/name ` in the field.
 * - source: where the command comes from. "agent" is a command of the agent
 *   itself, "repository" a file in the folder of the thread, "user" a file
 *   of the owner, "plugin" a plugin, "skill" a skill.
 * - hint: the words that the command takes, such as "[file]".
 */
export type SlashCommand = {
  name: string
  description: string
  hint?: string
  source: "agent" | "repository" | "user" | "plugin" | "skill"
}

/**
 * The draft of a commit message or of a pull request text, for the dialog
 * of the owner's git buttons (owner git spec 5.4). Not in the log.
 * - command: the id of the `git.draft` command that asked for it, so a
 *   dialog fills only from its own ask.
 * - subject (a commit) or title (a pull request), and body: the text, when
 *   the state is `ready`.
 * - paths: the ticked paths that the model read, for a commit.
 * - cut: the files whose text was cut to its cap.
 * - chars: the characters of diff that the model read.
 * - model: the id of the model, such as `claude-haiku-5-5`.
 */
export type GitDraft = {
  kind: "commit" | "pr"
  command: string
  state: "drafting" | "ready" | "failed"
  subject?: string
  title?: string
  body?: string
  paths?: string[]
  cut?: string[]
  chars?: number
  model?: string
}

/** The state of the session, as the `session` frame gives it. */
export type SessionInfo = {
  state: SessionState
  /**
   * Why the session failed or ended, or why a control is off now. A thread with
   * a queued message, no turn and "Pause new runs" on gets `PAUSED_REASON` of
   * the runner ("New runs are paused on the machine that runs the agents.").
   */
  reason?: string
  can: Capabilities
  options: SessionOption[]
  queued: QueuedDraft[]
  /**
   * The changes of the place of the thread, read from git. It is not in the
   * log. `"reading"`: the place has a folder, and the first read has not
   * come yet. Left out for a place with no folder or no git, and by a
   * source that does not read changes.
   */
  changes?: PlaceChanges | "reading"
  /**
   * Why the last read of the changes failed. Only next to `changes`, and
   * left out once a read succeeds. A runner from before this field leaves it
   * out, and an app from before it ignores it.
   */
  changesError?: ChangesError
  /**
   * The commands and skills of the agent, from the driver, for the slash
   * menu. Not in the log. Left out when the driver gave none yet.
   */
  commands?: SlashCommand[]
  /**
   * Set, with no `commands`, for a reader that asked for the list only when it
   * changes (`COMMANDS_HEADER`): the list is the one of the last frame, so the
   * reader keeps it.
   */
  commandsKept?: true
  /**
   * The last draft that a `git.draft` of the thread asked for (owner git
   * spec 5.4). Not in the log. Left out when the thread has no draft.
   */
  gitDraft?: GitDraft
}

/** The block of text or thinking that is open now. */
export type OpenBlock = {
  step: number
  kind: "text" | "thinking"
  /** The text from the start of the block to now. */
  text: string
}

/** The output so far of a tool call that runs now. */
export type OpenToolOutput = {
  step: number
  toolUseId: string
  text: string
  /** True when the start of the output is gone. */
  cut: boolean
  /** True when no more output comes while the call runs. */
  last?: true
}

/** What is open now: the partial block, and the output of each running call. */
export type OpenState = {
  block: OpenBlock | null
  /** In step order. */
  toolOutputs: OpenToolOutput[]
}

/** How a segment of the session ended. */
export type SegmentEnd = "succeeded" | "failed" | "cancelled"

/**
 * One frame of a subscription.
 *
 * `segment`: a host whose session is a chain of logs (each with its own step
 * numbers) names the log of the frame. A step number is unique within one
 * segment. A host with one log leaves it out.
 *
 * - event: a stored event. It can replay, and its cursor is the place after
 *   it. A run event (`step.start`, `tool.result` and the others that the run
 *   reducer knows) may leave out its `seq`: the page then counts the events
 *   of each segment from 1. The step numbers are required.
 * - delta: live text, thinking, tool output or the command of a Bash call
 *   while the model writes it. It has no cursor, so it never replays.
 * - snapshot: what is open at a join. It replaces the partial text and the
 *   partial output: a delta has no cursor, so the page cannot know which
 *   deltas it has.
 * - live: the replay is complete. Each frame after it is live. With a
 *   segment, it names the newest segment, which may have no event yet.
 * - session: the state of the session. The host sends it at the start and
 *   again at each change.
 * - end: the segment (or the session, with no segments) reached an end
 *   state, and its log is complete.
 * - clock: the time of the host, for a clock that counts live. A host may
 *   send it first on each subscription.
 * - reset: the history changed below the page. The page clears and
 *   subscribes again from null.
 * - gap: the stream starts at a turn, not at `seq` 1 (thread protocol spec
 *   5.13). `before` is the cursor for the page of older turns, and `turns`
 *   the count of turns before it.
 */
export type SessionFrame<E extends { type: string } = SessionEvent> =
  | { type: "event"; cursor: Cursor; event: E; segment?: string }
  | {
      type: "delta"
      kind: "text" | "thinking"
      step: number
      text: string
      segment?: string
    }
  | {
      type: "delta"
      kind: "tool"
      step: number
      toolUseId: string
      text: string
      /** The host skipped output: the text replaces what the page has. */
      cut?: true
      /** The text is the whole output so far: it replaces what the page has. */
      replace?: true
      /** No more output comes while the call runs. */
      last?: true
      segment?: string
    }
  | {
      type: "delta"
      /** The command of a Bash call while the model writes it. */
      kind: "command"
      step: number
      toolUseId: string
      at: number
      text: string
      segment?: string
    }
  | { type: "snapshot"; open: OpenState; segment?: string }
  | { type: "live"; segment?: string }
  | ({ type: "session" } & SessionInfo)
  | { type: "end"; state: SegmentEnd; segment?: string }
  | { type: "clock"; now: number }
  | { type: "reset" }
  | { type: "gap"; before: Cursor; turns: number }

/**
 * An event of the transcript. A host can add event kinds of its own (a host
 * event kind, such as `host.card`). The page shows each one with the
 * renderer that the host gives for its type.
 */
export type SessionEvent = UserMessageEvent | { type: string }

/**
 * The one object that a host gives the chat. Only `subscribe` is required.
 * Each other function is a control: a missing function means the control
 * never shows.
 */
export type SessionSource<E extends { type: string } = SessionEvent> = {
  /**
   * History, then live frames. `from` is the last cursor that the page has,
   * or null. The frames end when the connection ends: the page subscribes
   * again from its last cursor. Throw a `SessionGoneError` when the session
   * does not exist, so the page stops.
   *
   * A source whose quiet stream has keepalives calls `heard` for each part of
   * the stream, so the page knows when it last heard the machine. A source
   * with none never calls it.
   */
  subscribe(
    from: Cursor | null,
    signal: AbortSignal,
    heard?: () => void,
  ): AsyncIterable<SessionFrame<E>>
  send?(draft: Draft, how: "auto" | "steer" | "interrupt"): Promise<void>
  cancel?(): Promise<void>
  answerApproval?(
    id: string,
    answer: "approve" | "deny",
    note?: string,
  ): Promise<void>
  removeQueued?(id: string): Promise<void>
  upload?(file: File): Promise<AttachmentRef>
  setOption?(id: string, value: string): Promise<void>
  /** Starts the failed turn again. Only for the state `failed`. */
  retry?(): Promise<void>
}

/**
 * The session does not exist, and a new try will not change that. A source
 * throws it from `subscribe`, and the page stops.
 */
export class SessionGoneError extends Error {
  constructor(message = "The session does not exist.") {
    super(message)
    this.name = "SessionGoneError"
  }
}
