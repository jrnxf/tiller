// The frames of the line of a runner to the hub (thread protocol spec 5.7).
// A frame is a plain JSON value, so these schemas hold over any transport:
// a WebSocket or HTTP (question 7.1). New messages: their types come from
// these schemas. Each object schema is loose, so a side keeps the fields
// that it does not know (rule 7). The rules of the copy are in `copy.ts`.
import { z } from "zod"

import { type CommandType, commandSchema, receiptSchema } from "./commands"
import { isFileId } from "./files"
import { deltaEventSchema, openStateSchema, sessionInfoSchema } from "./schema"
import { entrySchema, logIdSchema, threadSummarySchema } from "./thread"
import { type VersionRange, versionRangeSchema } from "./version"

/** The most entries in one `entries` frame. */
export const MAX_BATCH_ENTRIES = 500

/** The most bytes of one `entries` frame, as UTF-8 JSON. */
export const MAX_BATCH_BYTES = 1_000_000

/** The most file ids in one `files` frame: about 67 KB of JSON. */
export const MAX_FILES_IDS = 1000

const version = z.number().int().positive()
const thread = z.uuid()
const seq = z.number().int().nonnegative()

// --- Runner to hub ----------------------------------------------------------

/**
 * The features that a runner can name in its `hello`. `turn.setup`: the
 * fields `session` and `options` of `message.send`. `reminder.post`: the
 * command of that name. `automation.draft`: the frames `draft.ask` and
 * `draft.cancel`. `secret.answer`: the command of that name (secret prompt
 * spec 5.3). `triggers.github`: the frame `triggers`, and the reads that
 * follow it. A runner that only takes the frame must not name it, or the owner
 * hears nothing about an automation that no event starts. `thread.home`: the
 * frame `home.ask` (no-folder threads spec 4.3). `thread.new`: the frame
 * `new.ask` (protocol spec 5.28).
 */
export const RUNNER_FEATURES = {
  turnSetup: "turn.setup",
  reminderPost: "reminder.post",
  automationDraft: "automation.draft",
  secretAnswer: "secret.answer",
  automationQuiet: "automation.quiet",
  triggersGithub: "triggers.github",
  threadHome: "thread.home",
  threadNew: "thread.new",
} as const

/**
 * The features that a hub can name in its `welcome`. `commands.changes`: the
 * hub keeps the slash command list of a thread over a `state` frame with
 * `commandsKept`, so the runner sends the list only when it changes.
 */
export const HUB_FEATURES = {
  commandsOnChange: "commands.changes",
} as const

/**
 * The command types that the hub must hold back from a runner with these
 * features. A runner closes its line on a command that it does not know, and
 * the hub sends the command again on each new line, so one such command would
 * keep the runner off the hub.
 */
export function unknownCommandsOf(
  features: readonly string[] | undefined,
): CommandType[] {
  const unknown: CommandType[] = []
  if (features?.includes(RUNNER_FEATURES.reminderPost) !== true) {
    unknown.push("reminder.post")
  }
  if (features?.includes(RUNNER_FEATURES.secretAnswer) !== true) {
    unknown.push("secret.answer")
  }
  return unknown
}

/** The first frame of the runner on a line. */
export const lineHelloSchema = z
  .looseObject({
    type: z.literal("hello"),
    /** The protocol version of the runner: the highest that it speaks. */
    version,
    /**
     * Each version that the runner speaks (hub copy spec 5.4). A runner
     * with no field speaks only `version`. Read it with `helloVersions`.
     */
    versions: versionRangeSchema.optional(),
    /** The id of the runner. */
    runner: z.string().min(1),
    /** The name of the runner, for the owner. */
    name: z.string(),
    /**
     * What this runner knows beyond the first form of its protocol version
     * (`RUNNER_FEATURES`). A new optional field of a command needs no new
     * version, but an older runner drops it in silence, so the hub sends it
     * only to a runner that names it here. With no field, it knows none.
     */
    features: z.array(z.string()).optional(),
  })
  // Two values that differ would give two readers two answers.
  .refine(
    (hello) =>
      hello.versions === undefined ||
      (hello.version >= hello.versions.min &&
        hello.version <= hello.versions.max),
    { message: "The version is not in versions.", path: ["version"] },
  )
export type LineHello = z.infer<typeof lineHelloSchema>

/** The versions that the runner of a `hello` speaks. */
export function helloVersions(hello: LineHello): VersionRange {
  return hello.versions ?? { min: hello.version, max: hello.version }
}

/** One thread of the runner, as the `index` frame gives it. */
export const indexThreadSchema = z
  .looseObject({
    thread,
    /** The id of the log of the thread. */
    log: logIdSchema,
    /** The last `seq` of the log, or 0 for a log with no entry. */
    seq,
    /** The summary of the thread (spec 5.8). */
    summary: threadSummarySchema,
  })
  // The summary repeats the id and the last `seq`. Two values that differ
  // would give two readers two answers, so the frame refuses them.
  .refine((item) => item.summary.id === item.thread, {
    message: "The summary names another thread.",
    path: ["summary", "id"],
  })
  .refine((item) => item.summary.seq === item.seq, {
    message: "The summary gives another seq.",
    path: ["summary", "seq"],
  })
export type IndexThread = z.infer<typeof indexThreadSchema>

/** Each thread of the runner. The runner sends it after each `welcome`. */
export const lineIndexSchema = z.looseObject({
  type: z.literal("index"),
  threads: z.array(indexThreadSchema),
})
export type LineIndex = z.infer<typeof lineIndexSchema>

/**
 * The entries of one log after a `seq`, in order. At most
 * `MAX_BATCH_ENTRIES` entries and `MAX_BATCH_BYTES` bytes.
 */
export const lineEntriesSchema = z.looseObject({
  type: z.literal("entries"),
  thread,
  log: logIdSchema,
  entries: z.array(entrySchema).max(MAX_BATCH_ENTRIES),
})
export type LineEntries = z.infer<typeof lineEntriesSchema>

/** The state of a thread, with the `seq` of the log that it belongs to. */
export const lineStateSchema = z.looseObject({
  type: z.literal("state"),
  thread,
  seq,
  /** The state as the runner keeps it: without the fields of the hub. */
  state: sessionInfoSchema,
  /**
   * The time in ms that the state got its name, by the runner clock
   * (`stateSince` of the summary, spec 5.17). The hub copies it, so it never
   * uses the time that the frame came. A plain number, as the `at` of an
   * entry: a frame that fails the schema closes the line, so the hub refuses
   * a time that its column cannot hold in place of the whole line.
   */
  since: z.number().optional(),
})
export type LineState = z.infer<typeof lineStateSchema>

/** A live delta of a thread that an app watches. It has no entry. */
export const lineDeltaSchema = z.looseObject({
  type: z.literal("delta"),
  thread,
  /** The turn of the delta. */
  turn: z.string().optional(),
  event: deltaEventSchema,
})
export type LineDelta = z.infer<typeof lineDeltaSchema>

/** What is open in a watched thread, for an app that joins in a turn. */
export const lineSnapshotSchema = z.looseObject({
  type: z.literal("snapshot"),
  thread,
  turn: z.string().optional(),
  open: openStateSchema,
})
export type LineSnapshot = z.infer<typeof lineSnapshotSchema>

/** The receipt of a command that came down the line. */
export const lineReceiptSchema = z.looseObject({
  type: z.literal("receipt"),
  thread,
  receipt: receiptSchema,
})
export type LineReceipt = z.infer<typeof lineReceiptSchema>

/** The owner deleted this thread. */
export const lineGoneSchema = z.looseObject({
  type: z.literal("gone"),
  thread,
})
export type LineGone = z.infer<typeof lineGoneSchema>

const bytes = z.number().int().nonnegative()

/**
 * The numbers of the Mac of the runner, each 60s (hub copy spec 5.12 and
 * 5.13). The hub keeps the last one for Machines and for the plan usage of
 * a browser or a phone.
 */
export const lineMachineSchema = z.looseObject({
  type: z.literal("machine"),
  /** The turns that run now on the runner. */
  turns: z.number().int().nonnegative(),
  /** The share of all the cores in use, from 0 to 1. */
  cpu: z.number().min(0).max(1),
  /** The memory in use and the whole memory, in bytes. */
  memory: z.looseObject({ used: bytes, total: bytes }),
  /** The free space of the disk of the data folder of the runner, in bytes. */
  disk: z.looseObject({ free: bytes }),
  /**
   * The plan limits of the providers, as `GET /v1/limits` of the runner gives
   * them. A reader checks them apart with `readPlanLimits`: a frame that
   * fails its schema closes the line, and a bad window must not. An older
   * runner sends none.
   */
  limits: z.unknown().optional(),
})
export type LineMachine = z.infer<typeof lineMachineSchema>

/**
 * The answer to a `draft.ask`. The answer is an `automationDraftAnswerSchema`,
 * and the hub checks it apart: a frame that fails its schema closes the line,
 * and a bad draft must not.
 */
export const lineDraftAnswerSchema = z.looseObject({
  type: z.literal("draft.answer"),
  /** The id of the `draft.ask`. */
  id: z.string(),
  answer: z.unknown(),
})
export type LineDraftAnswer = z.infer<typeof lineDraftAnswerSchema>

/**
 * The answer to a `home.ask`: a `threadHomeAnswerSchema`, which the hub
 * checks apart, as it does a draft.
 */
export const lineHomeAnswerSchema = z.looseObject({
  type: z.literal("home.answer"),
  /** The id of the `home.ask`. */
  id: z.string(),
  answer: z.unknown(),
})
export type LineHomeAnswer = z.infer<typeof lineHomeAnswerSchema>

/**
 * The answer to a `new.ask`: a `newThreadAnswerSchema`, which the hub checks
 * apart, as it does a draft.
 */
export const lineNewAnswerSchema = z.looseObject({
  type: z.literal("new.answer"),
  /** The id of the `new.ask`. */
  id: z.string(),
  answer: z.unknown(),
})
export type LineNewAnswer = z.infer<typeof lineNewAnswerSchema>

/**
 * The icon of each repository that the runner read since the last frame, as
 * an offer (spec 5.29): the hub asks for the bytes that it lacks. A long list
 * comes in more than one frame. The hub checks each value apart: a frame that
 * fails its schema closes the line, and a bad offer must not. An older hub
 * skips the frame (rule 7).
 */
export const lineIconsSchema = z.looseObject({
  type: z.literal("icons"),
  icons: z.array(
    z.looseObject({
      /** The repository, as `owner/name`. */
      repository: z.string(),
      /**
       * The path of the file in the repository, and the SHA-256 of its bytes
       * in hex. Null: the runner read the repository and it has no icon.
       */
      icon: z.looseObject({ path: z.string(), hash: z.string() }).nullable(),
    }),
  ),
})
export type LineIcons = z.infer<typeof lineIconsSchema>

/** The icon that an `icon.want` asked for. */
export const lineIconSchema = z.looseObject({
  type: z.literal("icon"),
  repository: z.string(),
  path: z.string(),
  /** The bytes in base64: at most `ICON_MAX_BYTES` before it. */
  data: z.string(),
})
export type LineIcon = z.infer<typeof lineIconSchema>

/**
 * One runner of `GET /v1/runners` on the hub, for Machines (hub copy spec
 * 5.12): each runner that ever opened a line. `removed`: the owner removed
 * it, and it has not paired again. Its copy stays readable until the owner
 * deletes it with `DELETE /v1/runners/:id/copy` (spec 5.9).
 */
export const hubRunnerSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  /** The protocol version of its last line. */
  version: z.number().int(),
  /** Its line is open now. */
  open: z.boolean(),
  /** When the hub last heard from it, in ms. */
  heardAt: z.number(),
  removed: z.boolean(),
  /** The count of the copies of its threads that are not gone. */
  threads: z.number().int().nonnegative(),
  /** The count of its commands that wait in the mailbox. */
  waiting: z.number().int().nonnegative(),
  /**
   * The threads of its waiting commands, oldest command first, at most
   * `HUB_WAITING_THREADS_MAX`, with the title of its copy, or null for a
   * thread with no copy or no title. `gone`: the Mac deleted the thread. A
   * hub before this field gives none.
   */
  waitingThreads: z
    .array(
      z.looseObject({
        thread: z.string(),
        title: z.string().nullable(),
        gone: z.boolean().optional(),
      }),
    )
    .optional(),
  /** The count of the threads with a waiting command past the list. */
  waitingThreadsMore: z.number().int().nonnegative().optional(),
  /** Its last `machine` frame, or null for none. */
  machine: lineMachineSchema.nullable(),
})
export type HubRunner = z.infer<typeof hubRunnerSchema>

/** The most threads of waiting commands of one runner in `GET /v1/runners`. */
export const HUB_WAITING_THREADS_MAX = 5

/** The answer of `GET /v1/runners`. */
export const hubRunnerListSchema = z.looseObject({
  runners: z.array(hubRunnerSchema),
  /**
   * The highest protocol version that the hub speaks. A runner of a lower
   * version shows "Update this Mac" (hub copy spec 5.4). A hub before this
   * field gives none.
   */
  version: z.number().int().optional(),
})
export type HubRunnerList = z.infer<typeof hubRunnerListSchema>

// --- Hub to runner ----------------------------------------------------------

/** The answer of the hub to `hello`. */
export const lineWelcomeSchema = z.looseObject({
  type: z.literal("welcome"),
  /** The protocol version of the line. */
  version,
  /**
   * The id of the hub, as `GET /v1/info` gives it. The runner checks it
   * against the id in `hub.json` (sign-in spec 5.8), so it is required.
   */
  hub: z.string().min(1),
  /**
   * What this hub knows beyond the first form of its protocol version
   * (`HUB_FEATURES`). With no field, it knows none.
   */
  features: z.array(z.string()).optional(),
})
export type LineWelcome = z.infer<typeof lineWelcomeSchema>

/** The hub asks for the entries of a thread after the `seq` it holds. */
export const lineWantSchema = z.looseObject({
  type: z.literal("want"),
  thread,
  /** The last `seq` of the copy, or 0 for a copy with no entry. */
  seq,
})
export type LineWant = z.infer<typeof lineWantSchema>

/** The copy holds this thread through this `seq`. */
export const lineAckSchema = z.looseObject({
  type: z.literal("ack"),
  thread,
  log: logIdSchema,
  seq,
})
export type LineAck = z.infer<typeof lineAckSchema>

/** An app watches this thread now, or no app does. */
export const lineWatchSchema = z.looseObject({
  type: z.literal("watch"),
  thread,
  watched: z.boolean(),
})
export type LineWatch = z.infer<typeof lineWatchSchema>

/**
 * The files that the entries of the live copies of the runner name and that
 * the hub lacks, after each `welcome` (hub copy spec 5.10, issue 18). The
 * runner sends each one that its store holds. A long list comes in more
 * than one frame. A runner of before skips the frame (rule 7).
 */
export const lineFilesSchema = z.looseObject({
  type: z.literal("files"),
  ids: z
    .array(z.string().refine(isFileId, "Not a file id."))
    .max(MAX_FILES_IDS),
})
export type LineFiles = z.infer<typeof lineFilesSchema>

/** A command from the mailbox. */
export const lineCommandSchema = z.looseObject({
  type: z.literal("command"),
  command: commandSchema,
})
export type LineCommand = z.infer<typeof lineCommandSchema>

/**
 * A sentence of a phone, for the runner to read into a draft of an automation
 * (automations spec 5.13). Only for a runner that names the feature
 * `automation.draft`. The hub stores nothing of it, and a line that closes
 * ends the read. The runner checks the request as its own route does.
 */
export const lineDraftAskSchema = z.looseObject({
  type: z.literal("draft.ask"),
  id: z.string(),
  request: z.unknown(),
})
export type LineDraftAsk = z.infer<typeof lineDraftAskSchema>

/** Nobody waits for the answer of this `draft.ask`: the runner ends the read. */
export const lineDraftCancelSchema = z.looseObject({
  type: z.literal("draft.cancel"),
  id: z.string(),
})
export type LineDraftCancel = z.infer<typeof lineDraftCancelSchema>

/**
 * What the runner must read on GitHub (event triggers spec 5.13), after each
 * `welcome` and after each change. Each frame holds the whole list, and an
 * empty one stops the reads. Only for a runner that names the feature
 * `triggers.github`. The runner checks the list apart, with
 * `readGitHubTriggerList`: one bad entry must not cost the others.
 */
export const lineTriggersSchema = z.looseObject({
  type: z.literal("triggers"),
  github: z.unknown(),
})
export type LineTriggers = z.infer<typeof lineTriggersSchema>

/**
 * An app asks for the own folder of a thread with no folder (no-folder
 * threads spec 4.3). Only for a runner that names the feature `thread.home`.
 */
export const lineHomeAskSchema = z.looseObject({
  type: z.literal("home.ask"),
  id: z.string(),
  thread,
})
export type LineHomeAsk = z.infer<typeof lineHomeAskSchema>

/**
 * An app opens the new thread page for this runner (protocol spec 5.28).
 * Only for a runner that names the feature `thread.new`.
 */
export const lineNewAskSchema = z.looseObject({
  type: z.literal("new.ask"),
  id: z.string(),
})
export type LineNewAsk = z.infer<typeof lineNewAskSchema>

/**
 * The hub lacks the icon that the runner offered for this repository (spec
 * 5.29). Only a runner that sent an `icons` frame gets it, so it needs no
 * feature name.
 */
export const lineIconWantSchema = z.looseObject({
  type: z.literal("icon.want"),
  repository: z.string(),
})
export type LineIconWant = z.infer<typeof lineIconWantSchema>

// --- Both -------------------------------------------------------------------

/** Is the line alive? The other side answers with `pong`. */
export const linePingSchema = z.looseObject({ type: z.literal("ping") })
export type LinePing = z.infer<typeof linePingSchema>

export const linePongSchema = z.looseObject({ type: z.literal("pong") })
export type LinePong = z.infer<typeof linePongSchema>

// --- The seen mark (spec 5.16) ----------------------------------------------

/**
 * The seen mark of a thread grew on the side that sends it. The side that
 * gets it keeps the larger mark as it is (`takeSeen`), so a drop or a repeat
 * loses nothing. A side limits only a write of its own devices, by its own
 * last entry (`raiseSeen`): the sender limited this mark already.
 */
export const lineSeenSchema = z.looseObject({
  type: z.literal("seen"),
  thread,
  seq,
})
export type LineSeen = z.infer<typeof lineSeenSchema>

// --- The frames of each side ------------------------------------------------

/** A frame that the runner sends. The hub checks it with this schema. */
export const runnerFrameSchema = z.discriminatedUnion("type", [
  lineHelloSchema,
  lineIndexSchema,
  lineEntriesSchema,
  lineStateSchema,
  lineDeltaSchema,
  lineSnapshotSchema,
  lineReceiptSchema,
  lineGoneSchema,
  linePingSchema,
  linePongSchema,
  lineMachineSchema,
  lineSeenSchema,
  lineDraftAnswerSchema,
  lineHomeAnswerSchema,
  lineNewAnswerSchema,
  lineIconsSchema,
  lineIconSchema,
])
export type RunnerFrame = z.infer<typeof runnerFrameSchema>

/** A frame that the hub sends. The runner checks it with this schema. */
export const hubFrameSchema = z.discriminatedUnion("type", [
  lineWelcomeSchema,
  lineWantSchema,
  lineAckSchema,
  lineWatchSchema,
  lineCommandSchema,
  lineFilesSchema,
  linePingSchema,
  linePongSchema,
  lineSeenSchema,
  lineDraftAskSchema,
  lineDraftCancelSchema,
  lineTriggersSchema,
  lineHomeAskSchema,
  lineNewAskSchema,
  lineIconWantSchema,
])
export type HubFrame = z.infer<typeof hubFrameSchema>

/**
 * A frame that came up or down the line, as its reader sees it.
 * - `frame`: a frame of a type that the reader knows, which fits its schema.
 * - `unknown`: a frame of a type that the reader does not know, from a newer
 *   side. The reader logs it once and skips it (protocol rule 7).
 * - `invalid`: no frame, or a known type that fails its schema. The hub
 *   closes the line with `LINE_CLOSE.frameInvalid`.
 */
export type FrameRead<T> =
  | { kind: "frame"; frame: T }
  | { kind: "unknown"; type: string }
  | { kind: "invalid"; error: z.ZodError }

type FrameOption = z.ZodObject<{ type: z.ZodLiteral<string> }>

/**
 * Reads one parsed JSON message with the frame schema of a side:
 * `runnerFrameSchema` on the hub, `hubFrameSchema` on the runner.
 */
export function readFrame<
  const O extends readonly [FrameOption, ...FrameOption[]],
>(
  schema: z.ZodDiscriminatedUnion<O>,
  value: unknown,
): FrameRead<z.output<z.ZodDiscriminatedUnion<O>>> {
  const type =
    typeof value === "object" && value !== null && "type" in value
      ? value.type
      : undefined
  if (
    typeof type === "string" &&
    !schema.options.some((option) => option.shape.type.value === type)
  ) {
    return { kind: "unknown", type }
  }
  const parsed = schema.safeParse(value)
  return parsed.success
    ? { kind: "frame", frame: parsed.data }
    : { kind: "invalid", error: parsed.error }
}

// --- The close codes of the line (hub copy spec 5.2) -----------------------

/**
 * The codes and the reasons with which the hub closes the line of a
 * runner. RFC 6455 keeps 4000 to 4999 for an application. A restart of the
 * hub closes with 1001, the code of the WebSocket standard. Either side may
 * close with 4400: the runner does on a frame of the hub other than `ping`
 * or `pong` before `welcome`.
 */
export const LINE_CLOSE = {
  /** A frame fails its schema, or comes before `welcome`. The runner connects again with the backoff. */
  frameInvalid: { code: 4400, reason: "frame_invalid" },
  /** The credential was removed while the line was open. The runner stops. */
  signinRequired: { code: 4401, reason: "signin_required" },
  /** The credential belongs to another runner (sign-in spec). The runner stops. */
  runnerMismatch: { code: 4403, reason: "runner_mismatch" },
  /** A newer line of the same runner opened. The runner does not connect again from this line. */
  replaced: { code: 4409, reason: "replaced" },
  /** The hub does not speak the version of the runner. The runner stops and says "Update the runner". */
  versionRunner: { code: 4426, reason: "version_runner" },
} as const

/** The size of a frame in bytes, as UTF-8 JSON. */
export function frameBytes(frame: unknown): number {
  return new TextEncoder().encode(JSON.stringify(frame)).byteLength
}
