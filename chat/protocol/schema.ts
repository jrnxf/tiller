// The run-time schemas of the chat protocol (thread protocol spec 5.10). Each
// type of events.ts, session.ts and stream.ts has a zod schema here, and the
// proofs at the end of the file make tsc fail when a type and its schema
// differ, in either direction. A new message gets its schema first and its
// type from `z.infer`.
//
// Loose object schemas keep fields that a reader does not know (rule 7).
// A reader maps unfamiliar values of `pr.link.by` to `unknown`.
// This file imports only zod and the protocol (the chat-wall lint rule).
import { z } from "zod"

import { ANCHOR_KINDS } from "./session"

import type {
  ApprovalEvent,
  ApprovalField,
  ApprovalOption,
  ApprovalOptionKind,
  ApprovalParts,
  ApprovalPullRequest,
  ApprovalRequestEvent,
  ApprovalState,
  ApprovalUpdateEvent,
  AttachmentRef,
  BackgroundAgentsEvent,
  ChangeSummary,
  ChatShowEvent,
  CheckEvent,
  CheckStepRecord,
  CheckStepState,
  CommandDeltaEvent,
  CostEvent,
  Cut,
  DeltaEvent,
  FileChange,
  Json,
  JsonObject,
  MirrorErrorEvent,
  ModelRefusalEvent,
  ModelSpendEvent,
  NetworkLevel,
  NoteEvent,
  PlanEvent,
  PlatformEvent,
  QuestionEvent,
  QuestionItem,
  QuestionOption,
  QuestionReply,
  QuestionState,
  QuestionUpdateEvent,
  RateLimitSampleEvent,
  ResultEvent,
  RunCancelEvent,
  RunStartEvent,
  SandboxEvent,
  SandboxNetworkEvent,
  SandboxProfileEvent,
  SandboxState,
  ServiceLineEvent,
  SteerDropEvent,
  SteerEvent,
  SteerNowEvent,
  SteerReadEvent,
  SteerRemoveEvent,
  StepEndEvent,
  StepKind,
  StepStartEvent,
  StepStatus,
  StepUsageEvent,
  StoredEvent,
  StoredEventBody,
  TextDeltaEvent,
  TextPart,
  ThinkingDeltaEvent,
  TokenCounts,
  ToolInputEvent,
  ToolOutputEvent,
  ToolResultEvent,
} from "./events"
import type {
  Anchor,
  Capabilities,
  Cursor,
  AutomationFrom,
  DeviceFrom,
  DiffAnchor,
  Draft,
  GitDraft,
  MessageFrom,
  Note,
  OpenBlock,
  OpenState,
  OpenToolOutput,
  OtherAnchor,
  OtherFrom,
  PageAnchor,
  ChangesError,
  PlaceChanges,
  PlaceFile,
  PlaceFileList,
  QueuedDraft,
  SegmentEnd,
  SessionEvent,
  SessionFrame,
  SessionInfo,
  SessionOption,
  SessionState,
  SlashCommand,
  TextAnchor,
  ThreadFrom,
  UserMessageEvent,
  WatchFrom,
} from "./session"
import type {
  ApiClock,
  ApiCommandDelta,
  ApiGap,
  ApiLive,
  ApiLogged,
  ApiOutputFormat,
  ApiReset,
  ApiRunDelta,
  ApiRunEnd,
  ApiSession,
  ApiSnapshot,
  ApiStepStart,
  ApiToolInput,
  ApiToolOutput,
  RunState,
} from "./stream"

// --- Shared parts -----------------------------------------------------------

// Json is recursive, so its schema names the type, and no proof below can
// check these two schemas: only the type annotation guards them. The proofs
// check every type that holds them.
export const jsonSchema: z.ZodType<Json> = z.lazy(() =>
  z.union([
    z.null(),
    z.boolean(),
    z.number(),
    z.string(),
    z.array(jsonSchema),
    z.record(z.string(), jsonSchema),
  ]),
)

export const jsonObjectSchema: z.ZodType<JsonObject> = z.record(
  z.string(),
  jsonSchema,
)

/** The id of a git commit: 40 hex digits, or 64 in a SHA-256 repository. */
export const commitShaSchema = z
  .string()
  .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, "A commit is 40 or 64 hex digits.")

export const stepKindSchema = z.enum(["text", "thinking", "tool"])

export const stepStatusSchema = z.enum(["done", "error", "dropped", "stopped"])

export const tokenCountsSchema = z.looseObject({
  inputTokens: z.number(),
  outputTokens: z.number(),
  cacheReadTokens: z.number(),
  cacheCreationTokens: z.number(),
  thinkingTokens: z.number(),
})

// A zone that is no short text counts as none: the words of the owner must
// not be refused for it.
const deviceTimeZone = z.string().max(100).optional().catch(undefined)

export const attachmentRefSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  kind: z.enum(["image", "file"]),
  bytes: z.number(),
})

// --- Notes (notes spec 5.2 to 5.5) ------------------------------------------
// The schemas check the shape. The limits are in `notesProblem`, so a cap
// can change with no change to what a reader of the log takes.

export const textAnchorSchema = z.looseObject({
  kind: z.literal("text"),
  seq: z.number(),
  start: z.number(),
  end: z.number(),
  quote: z.string(),
  prefix: z.string(),
  suffix: z.string(),
})

const diffSideSchema = z.enum(["old", "new"])

export const diffAnchorSchema = z.looseObject({
  kind: z.literal("diff"),
  file: z.string(),
  side: diffSideSchema,
  startSide: diffSideSchema.optional(),
  start: z.number(),
  end: z.number(),
  source: z.union([
    z.looseObject({ seq: z.number() }),
    z.looseObject({ commit: z.string() }),
  ]),
  lines: z.string(),
})

export const pageAnchorSchema = z.looseObject({
  kind: z.literal("page"),
  page: z.union([
    z.looseObject({ attachment: z.string() }),
    z.looseObject({ seq: z.number(), block: z.number() }),
  ]),
  selector: z.string(),
  tag: z.string(),
  quote: z.string().optional(),
  prefix: z.string().optional(),
  suffix: z.string().optional(),
  label: z.string().optional(),
  more: z.array(z.string()).optional(),
})

const knownKinds: readonly string[] = ANCHOR_KINDS

/**
 * An anchor of a kind that this reader does not know (rule 3). A known kind
 * with a wrong shape fails, so it never reads as an unknown one.
 */
export const otherAnchorSchema = z.looseObject({
  kind: z.string().refine((kind) => !knownKinds.includes(kind)),
})

export const anchorSchema = z.union([
  textAnchorSchema,
  diffAnchorSchema,
  pageAnchorSchema,
  otherAnchorSchema,
])

export const noteSchema = z.looseObject({
  id: z.string(),
  text: z.string(),
  on: anchorSchema,
})

// Runner issue 09: the upload answer.
/**
 * The answer of an upload (`POST /v1/attachments`, runner spec 5.9): the
 * reference, with what the bytes showed. The host and the runner answer the
 * same shape. The host sends null where the runner leaves a field out.
 */
export const uploadAnswerSchema = z.looseObject({
  attachment: attachmentRefSchema.extend({
    mediaType: z.string().nullable().optional(),
    width: z.number().nullable().optional(),
    height: z.number().nullable().optional(),
  }),
})
export type UploadAnswer = z.infer<typeof uploadAnswerSchema>

export const approvalStateSchema = z.enum([
  "pending",
  "approved",
  "denied",
  "not_used",
  "cancelled",
])

export const approvalFieldSchema = z.looseObject({
  label: z.string(),
  value: z.string(),
})

export const approvalPullRequestSchema = z.looseObject({
  repository: z.string(),
  title: z.string(),
  body: z.string(),
  head: z.string(),
  base: z.string().nullable(),
  number: z.number().nullable(),
})

export const approvalOptionKindSchema = z.enum([
  "allow_once",
  "allow_always",
  "reject_once",
  "reject_always",
])

export const approvalOptionSchema = z.looseObject({
  id: z.string(),
  label: z.string(),
  kind: approvalOptionKindSchema,
})

export const changeSummarySchema = z.looseObject({
  files: z.number(),
  added: z.number(),
  removed: z.number(),
})

export const fileChangeSchema = z.looseObject({
  path: z.string(),
  status: z.enum(["added", "modified", "deleted", "type_changed"]),
  added: z.number().nullable(),
  removed: z.number().nullable(),
  patch: z.string().nullable(),
  omitted: z.enum(["binary", "large"]).nullable(),
})

export const sandboxStateSchema = z.enum(["starting", "running", "stopped"])

export const networkLevelSchema = z.enum(["none", "limited", "full"])

export const checkStepStateSchema = z.enum([
  "pass",
  "fail",
  "timeout",
  "memory_kill",
  "not_run",
])

export const checkStepRecordSchema = z.looseObject({
  name: z.string(),
  state: checkStepStateSchema,
  durationMs: z.number().nullable(),
  exitCode: z.number().nullable(),
  peakBytes: z.number().nullable(),
})

// --- Stored events (events.ts) ----------------------------------------------

export const runStartEventSchema = z.looseObject({
  type: z.literal("run.start"),
  model: z.string(),
  tools: z.array(z.string()),
  sessionId: z.string(),
  resumed: z.boolean(),
  origin: z.string().optional(),
})

const stepStartCommon = {
  type: z.literal("step.start"),
  step: z.number(),
  turn: z.number().optional(),
  reused: z.literal(true).optional(),
  parentToolUseId: z.string().optional(),
}

export const stepStartEventSchema = z.union([
  z.looseObject({
    ...stepStartCommon,
    kind: z.enum(["text", "thinking"]),
    toolName: z.undefined().optional(),
    toolUseId: z.undefined().optional(),
  }),
  z.looseObject({
    ...stepStartCommon,
    kind: z.literal("tool"),
    toolName: z.string(),
    toolUseId: z.string(),
  }),
])

export const stepEndEventSchema = z.looseObject({
  type: z.literal("step.end"),
  step: z.number(),
  kind: stepKindSchema,
  status: stepStatusSchema,
  durationMs: z.number(),
  text: z.string().optional(),
})

export const toolInputEventSchema = z.looseObject({
  type: z.literal("tool.input"),
  step: z.number(),
  toolName: z.string(),
  toolUseId: z.string(),
  input: jsonObjectSchema,
})

export const toolResultEventSchema = z.looseObject({
  type: z.literal("tool.result"),
  step: z.number().nullable(),
  toolUseId: z.string(),
  isError: z.boolean(),
  output: z.string(),
  diff: z.string().optional(),
})

export const approvalRequestEventSchema = z.looseObject({
  type: z.literal("approval.request"),
  step: z.number().nullable(),
  toolName: z.string(),
  toolUseId: z.string(),
  input: jsonObjectSchema,
})

export const stepUsageEventSchema = z.looseObject({
  ...tokenCountsSchema.shape,
  type: z.literal("step.usage"),
  step: z.number(),
})

export const costEventSchema = z.looseObject({
  type: z.literal("cost"),
  queryCostUsd: z.number(),
  totalCostUsd: z.number(),
  steps: z.array(z.looseObject({ step: z.number(), costUsd: z.number() })),
  estimate: z.literal(true),
})

export const rateLimitSampleEventSchema = z.looseObject({
  type: z.literal("rate_limit.sample"),
  window: z.string().nullable(),
  utilization: z.number().nullable(),
  resetsAt: z.number().nullable(),
  status: z.string(),
})

export const planEventSchema = z.looseObject({
  type: z.literal("plan"),
  items: z.array(
    z.looseObject({
      text: z.string(),
      state: z.enum(["pending", "in_progress", "completed", "cancelled"]),
    }),
  ),
  note: z.string().optional(),
})

export const resultEventSchema = z.looseObject({
  type: z.literal("result"),
  status: z.enum(["success", "error", "deferred"]),
  subtype: z.string(),
  stopReason: z.string().nullable(),
  terminalReason: z.string().nullable(),
  apiErrorStatus: z.number().nullable().optional(),
  totalCostUsd: z.number().nullable(),
  costIsEstimate: z.literal(true),
  usage: tokenCountsSchema,
  text: z.string().nullable(),
  structuredOutput: jsonSchema.nullable(),
  errors: z.array(z.string()),
})

export const backgroundAgentsEventSchema = z.looseObject({
  type: z.literal("background.agents"),
  count: z.number(),
})

export const mirrorErrorEventSchema = z.looseObject({
  type: z.literal("mirror_error"),
  error: z.string(),
  sessionId: z.string(),
})

export const steerEventSchema = z.looseObject({
  type: z.literal("steer"),
  id: z.string(),
  text: z.string(),
  attachments: z.array(attachmentRefSchema).optional(),
  notes: z.array(noteSchema).optional(),
  timeZone: deviceTimeZone,
  lines: z.array(z.string()).optional(),
})

export const steerReadEventSchema = z.looseObject({
  type: z.literal("steer.read"),
  id: z.string(),
})

export const steerRemoveEventSchema = z.looseObject({
  type: z.literal("steer.remove"),
  id: z.string(),
})

export const steerDropEventSchema = z.looseObject({
  type: z.literal("steer.drop"),
  id: z.string(),
})

export const steerNowEventSchema = z.looseObject({
  type: z.literal("steer.now"),
  id: z.string(),
  cut: z.enum(["text", "tool", "steer"]),
  resent: z.array(z.string()),
  held: z.array(z.string()),
})

export const noteEventSchema = z.looseObject({
  type: z.literal("note"),
  id: z.string(),
  text: z.string(),
  attachments: z.array(attachmentRefSchema).optional(),
})

/**
 * The restart check of the thread failed at a runner start, so its host
 * stays stopped until the runner starts again. It has no turn. A row of
 * failed starts writes it once: the runner writes none when the newest
 * entry that is not a `thread.update` is one already.
 */
export const restartFailedEventSchema = z.looseObject({
  type: z.literal("restart.failed"),
})
export type RestartFailedEvent = z.infer<typeof restartFailedEventSchema>

export const runCancelEventSchema = z.looseObject({
  type: z.literal("run.cancel"),
  from: z.enum(["queued", "running", "waiting"]),
  step: z.number().nullable(),
  cause: z.string().optional(),
})

export const textPartSchema = z.union([
  z.string(),
  z.looseObject({ hidden: z.number().int().min(0).max(0x10ffff) }),
])

const textPartsSchema = z.array(textPartSchema)

// The pieces that a writer sends: each list must hold only text and hidden
// characters, so a driver that writes a bad piece fails its contract.
export const approvalPartsSchema = z.looseObject({
  question: textPartsSchema.optional(),
  effect: textPartsSchema.optional(),
  fields: z.array(textPartsSchema).optional(),
  options: z.array(textPartsSchema).optional(),
})

// The pieces as a reader takes them: a list with a piece that it does not
// know (a newer kind, a bad value) reads as absent, so the card shows that
// text as it is.
export const approvalPartsReadSchema = z.looseObject({
  question: textPartsSchema.optional().catch(undefined),
  effect: textPartsSchema.optional().catch(undefined),
  fields: z.array(textPartsSchema).optional().catch(undefined),
  options: z.array(textPartsSchema).optional().catch(undefined),
})

export const approvalEventSchema = z.looseObject({
  type: z.literal("approval"),
  id: z.string(),
  step: z.number().nullable(),
  toolName: z.string(),
  toolUseId: z.string(),
  input: jsonObjectSchema,
  reason: z.string().nullable(),
  question: z.string(),
  effect: z.string(),
  fields: z.array(approvalFieldSchema),
  body: z.string().nullable(),
  pullRequest: approvalPullRequestSchema.nullable().optional(),
  changes: changeSummarySchema.nullable().optional(),
  calls: z.number(),
  state: z.literal("pending"),
  options: z.array(approvalOptionSchema).optional(),
  parts: approvalPartsSchema.optional(),
})

export const approvalUpdateEventSchema = z.looseObject({
  type: z.literal("approval.update"),
  id: z.string(),
  state: approvalStateSchema.exclude(["pending"]),
  note: z.string().nullable(),
  option: z.string().nullable().optional(),
})

export const questionStateSchema = z.enum([
  "pending",
  "answered",
  "skipped",
  "cancelled",
])

// Version 2 also accepts questions with no choices (more drivers, 5.12).
export const questionOptionSchema = z.looseObject({
  label: z.string(),
  description: z.string(),
  preview: z.string().optional(),
})

export const questionItemSchema = z
  .looseObject({
    id: z.string().optional(),
    question: z.string(),
    header: z.string(),
    options: z.array(questionOptionSchema).max(4),
    multiSelect: z.boolean(),
  })
  .superRefine((item, ctx) => {
    if (item.options.length === 0 && item.multiSelect) {
      ctx.addIssue({
        code: "custom",
        path: ["multiSelect"],
        message: "A question without options cannot allow multiple choices.",
      })
    }
    const seen = new Set<string>()
    for (const [index, option] of item.options.entries()) {
      if (seen.has(option.label)) {
        ctx.addIssue({
          code: "custom",
          path: ["options", index, "label"],
          message: `The label "${option.label}" is not unique.`,
        })
      }
      seen.add(option.label)
    }
  })

// A reply is exactly one kind: the picked labels, a text, or a skip of that
// one question. A reply with two kinds, as `{ labels, text }`, is refused,
// so no reader has to pick one. Other fields pass (rule 7), so a newer
// client may add one, as a note, and an older reader still reads the
// reply. The rules that need the question (a known label, one label for a
// single choice) are in `./question`.
const REPLY_KINDS = ["labels", "text", "skipped"] as const

const storedReplySchema = z
  .union([
    z.looseObject({ labels: z.array(z.string()).min(1) }),
    z.looseObject({ text: z.string().regex(/\S/) }),
    z.looseObject({ skipped: z.literal(true) }),
  ])
  .superRefine((reply, ctx) => {
    const kinds = REPLY_KINDS.filter((kind) => kind in reply)
    if (kinds.length !== 1) {
      ctx.addIssue({
        code: "custom",
        message:
          "A reply holds labels, a text or a skip, and only one of them.",
      })
    }
  })

// Version 1 logs can hold longer replies. Limit new commands only.
const MAX_ANSWER_LENGTH = 3000
export const questionReplySchema = storedReplySchema.refine(
  (reply) =>
    typeof reply.text !== "string" || reply.text.length <= MAX_ANSWER_LENGTH,
  {
    path: ["text"],
    message: `Keep each answer to at most ${MAX_ANSWER_LENGTH} characters.`,
  },
)

// The questions of one event, 1 to 4. The question texts are unique: the
// Claude driver keys each answer by its text, as the Agent SDK does.
export const questionItemsSchema = z
  .array(questionItemSchema)
  .min(1)
  .max(4)
  .superRefine((items, ctx) => {
    const seen = new Set<string>()
    for (const [index, item] of items.entries()) {
      if (seen.has(item.question)) {
        ctx.addIssue({
          code: "custom",
          path: [index, "question"],
          message: "The question text is not unique in the event.",
        })
      }
      seen.add(item.question)
    }
  })

export const questionEventSchema = z.looseObject({
  type: z.literal("question"),
  id: z.string(),
  step: z.number().nullable(),
  toolUseId: z.string(),
  questions: questionItemsSchema,
  state: z.literal("pending"),
})

// One schema for each close state, so an answer holds its replies, and a
// skip or a cancel holds none.
export const questionUpdateEventSchema = z.discriminatedUnion("state", [
  z.looseObject({
    type: z.literal("question.update"),
    id: z.string(),
    state: z.literal("answered"),
    answers: z.array(storedReplySchema).min(1).max(4),
  }),
  z.looseObject({
    type: z.literal("question.update"),
    id: z.string(),
    state: z.enum(["skipped", "cancelled"]),
    answers: z.null(),
  }),
])

export const modelRefusalEventSchema = z.looseObject({
  type: z.literal("model.refusal"),
  reason: z.enum(["endpoint", "model", "feature", "cap", "busy"]),
  status: z.number(),
  message: z.string(),
})

export const modelSpendEventSchema = z.looseObject({
  type: z.literal("model.spend"),
  usd: z.number(),
  spentUsd: z.number().optional(),
  heldUsd: z.number().optional(),
})

export const sandboxEventSchema = z.looseObject({
  type: z.literal("sandbox"),
  state: sandboxStateSchema,
})

export const sandboxNetworkEventSchema = z.looseObject({
  type: z.literal("sandbox.network"),
  from: networkLevelSchema,
  to: networkLevelSchema,
})

export const sandboxProfileEventSchema = z.looseObject({
  type: z.literal("sandbox.profile"),
  notice: z.enum(["none", "waiting", "changed", "building"]),
})

export const chatShowEventSchema = z.looseObject({
  type: z.literal("chat.show"),
  toolUseId: z.string(),
  file: attachmentRefSchema,
  caption: z.string().nullable(),
})

export const checkEventSchema = z.looseObject({
  type: z.literal("check"),
  toolUseId: z.string(),
  source: z.enum(["check.run", "pr.open"]),
  passed: z.boolean(),
  steps: z.array(checkStepRecordSchema),
})

export const serviceLineEventSchema = z.union([
  chatShowEventSchema,
  checkEventSchema,
  modelRefusalEventSchema,
  modelSpendEventSchema,
  rateLimitSampleEventSchema,
  sandboxEventSchema,
])

/** The schema of each stored event, by its type. */
export const storedEventSchemas = {
  "run.start": runStartEventSchema,
  "step.start": stepStartEventSchema,
  "step.end": stepEndEventSchema,
  "tool.input": toolInputEventSchema,
  "tool.result": toolResultEventSchema,
  "approval.request": approvalRequestEventSchema,
  approval: approvalEventSchema,
  "approval.update": approvalUpdateEventSchema,
  question: questionEventSchema,
  "question.update": questionUpdateEventSchema,
  "step.usage": stepUsageEventSchema,
  cost: costEventSchema,
  "rate_limit.sample": rateLimitSampleEventSchema,
  result: resultEventSchema,
  "background.agents": backgroundAgentsEventSchema,
  mirror_error: mirrorErrorEventSchema,
  steer: steerEventSchema,
  "steer.read": steerReadEventSchema,
  "steer.remove": steerRemoveEventSchema,
  "steer.drop": steerDropEventSchema,
  "steer.now": steerNowEventSchema,
  note: noteEventSchema,
  "run.cancel": runCancelEventSchema,
  "model.refusal": modelRefusalEventSchema,
  "model.spend": modelSpendEventSchema,
  sandbox: sandboxEventSchema,
  "sandbox.network": sandboxNetworkEventSchema,
  "sandbox.profile": sandboxProfileEventSchema,
  "chat.show": chatShowEventSchema,
  check: checkEventSchema,
  plan: planEventSchema,
} satisfies {
  [K in StoredEventBody["type"]]: z.ZodType<
    Extract<StoredEventBody, { type: K }>
  >
}

export const storedEventBodySchema = z.union([
  runStartEventSchema,
  stepStartEventSchema,
  stepEndEventSchema,
  toolInputEventSchema,
  toolResultEventSchema,
  approvalRequestEventSchema,
  approvalEventSchema,
  approvalUpdateEventSchema,
  questionEventSchema,
  questionUpdateEventSchema,
  stepUsageEventSchema,
  costEventSchema,
  rateLimitSampleEventSchema,
  resultEventSchema,
  backgroundAgentsEventSchema,
  mirrorErrorEventSchema,
  steerEventSchema,
  steerReadEventSchema,
  steerRemoveEventSchema,
  steerDropEventSchema,
  steerNowEventSchema,
  noteEventSchema,
  runCancelEventSchema,
  modelRefusalEventSchema,
  modelSpendEventSchema,
  sandboxEventSchema,
  sandboxNetworkEventSchema,
  sandboxProfileEventSchema,
  chatShowEventSchema,
  checkEventSchema,
  planEventSchema,
])

export const storedEventSchema = z.intersection(
  storedEventBodySchema,
  z.looseObject({ seq: z.number() }),
)

// --- Deltas (events.ts) -----------------------------------------------------

export const textDeltaEventSchema = z.looseObject({
  type: z.literal("text.delta"),
  step: z.number(),
  text: z.string(),
  stored: z.literal(false),
})

export const thinkingDeltaEventSchema = z.looseObject({
  type: z.literal("thinking.delta"),
  step: z.number(),
  text: z.string(),
  stored: z.literal(false),
})

export const toolOutputEventSchema = z.looseObject({
  type: z.literal("tool.output"),
  step: z.number(),
  toolUseId: z.string(),
  text: z.string(),
  cut: z.literal(true).optional(),
  stored: z.literal(false),
})

export const commandDeltaEventSchema = z.looseObject({
  type: z.literal("command.delta"),
  step: z.number(),
  toolUseId: z.string(),
  at: z.number(),
  text: z.string(),
  stored: z.literal(false),
})

export const deltaEventSchema = z.union([
  textDeltaEventSchema,
  thinkingDeltaEventSchema,
  toolOutputEventSchema,
  commandDeltaEventSchema,
])

export const platformEventSchema = z.union([
  storedEventSchema,
  deltaEventSchema,
])

// --- The session stream (session.ts) ----------------------------------------

export const cursorSchema = z.string()

export const sessionStateSchema = z.enum([
  "idle",
  "running",
  "waiting",
  "ended",
  "failed",
])

export const capabilitiesSchema = z.looseObject({
  send: z.union([
    z.literal(false),
    z.looseObject({
      whileBusy: z.enum(["none", "queue", "steer"]),
      interrupt: z.boolean(),
    }),
  ]),
  cancel: z.boolean(),
  approvals: z.boolean(),
  attachments: z.union([
    z.literal(false),
    z.looseObject({
      kinds: z.array(z.enum(["image", "file"])),
      maxBytes: z.number(),
      maxImageBytes: z.number().optional(),
      maxMessageBytes: z.number().optional(),
      maxFiles: z.number().optional(),
    }),
  ]),
})

export const sessionOptionSchema = z.looseObject({
  id: z.string(),
  label: z.string(),
  value: z.string(),
  choices: z.array(z.looseObject({ value: z.string(), label: z.string() })),
})

export const draftSchema = z.looseObject({
  id: z.string(),
  text: z.string(),
  attachments: z.array(attachmentRefSchema).optional(),
  notes: z.array(noteSchema).optional(),
  timeZone: deviceTimeZone,
})

export const threadFromSchema = z.looseObject({
  kind: z.literal("thread"),
  thread: z.uuid(),
  toolUseId: z.string(),
})

export const watchFromSchema = z.looseObject({
  kind: z.literal("watch"),
  repository: z.string(),
  number: z.number().int().positive(),
})

export const deviceFromSchema = z.looseObject({
  kind: z.literal("device"),
  device: z.uuid(),
  name: z.string(),
  client: z.string(),
})

export const automationFromSchema = z.looseObject({
  kind: z.literal("automation"),
  automation: z.uuid(),
  name: z.string(),
  run: z.uuid(),
  quiet: z.boolean().optional(),
})

const KNOWN_FROM_KINDS: ReadonlySet<string> = new Set([
  "thread",
  "watch",
  "device",
  "automation",
])

/**
 * A kind of a newer runner passes, so the message stays. A known kind must
 * fit its own shape.
 */
export const otherFromSchema = z.looseObject({
  kind: z.string().refine((kind) => !KNOWN_FROM_KINDS.has(kind), {
    message: "A known kind of from must fit its shape.",
  }),
})

/**
 * Who sent a message that is not the owner's words, or the device of a
 * message of the owner (`device`). One shape for `thread.create`,
 * `message.send`, queued drafts and `user.message`.
 */
export const messageFromSchema = z.union([
  threadFromSchema,
  watchFromSchema,
  deviceFromSchema,
  automationFromSchema,
  otherFromSchema,
])

/** The options of one message for its turn (`TurnOptions`). */
export const turnOptionsSchema = z.looseObject({
  model: z.string().optional(),
  effort: z.string().optional(),
  permissionMode: z.string().optional(),
})

// The fields of `TurnSetup`. A reader takes the message with no fresh
// session when a newer runner writes another value (rule 7).
const setupFields = {
  session: z.literal("fresh").optional().catch(undefined),
  options: turnOptionsSchema.optional(),
}

export const queuedDraftSchema = z.looseObject({
  id: z.string(),
  text: z.string(),
  at: z.number().optional(),
  logSeq: z.number().optional(),
  from: messageFromSchema.optional(),
  draftId: z.string().optional(),
  attachments: z.array(attachmentRefSchema).optional(),
  notes: z.array(noteSchema).optional(),
  timeZone: deviceTimeZone,
  ...setupFields,
})

export const userMessageEventSchema = z.looseObject({
  type: z.literal("user.message"),
  text: z.string(),
  draftId: z.string().optional(),
  queuedId: z.string().optional(),
  attachments: z.array(attachmentRefSchema).optional(),
  notes: z.array(noteSchema).optional(),
  timeZone: deviceTimeZone,
  command: z.string().optional(),
  from: messageFromSchema.optional(),
  ...setupFields,
})

export const placeFileSchema = z.looseObject({
  path: z.string(),
  added: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
  new: z.literal(true).optional(),
  deleted: z.literal(true).optional(),
  binary: z.literal(true).optional(),
  uncounted: z.literal(true).optional(),
  uncommitted: z.literal(true).optional(),
  unreadable: z.literal(true).optional(),
  unsearchable: z.literal(true).optional(),
  stagedRemoval: z.literal(true).optional(),
})

export const placeFileListSchema = z.looseObject({
  files: z.array(placeFileSchema),
  more: z.number().int().nonnegative(),
})

export const placeChangesSchema = z.looseObject({
  uncommitted: placeFileListSchema,
  branch: z
    .looseObject({ ...placeFileListSchema.shape, base: z.string() })
    .optional(),
  ahead: z.number().int().nonnegative().optional(),
  filtered: z.array(z.string()).optional(),
  head: commitShaSchema.optional(),
  current: z.string().optional(),
})

export const changesErrorSchema = z.looseObject({
  reason: z.string(),
  retryAt: z.number(),
})

export const slashCommandSchema = z.looseObject({
  name: z.string(),
  description: z.string(),
  hint: z.string().optional(),
  source: z
    .string()
    .pipe(
      z.enum(["agent", "repository", "user", "plugin", "skill"]).catch("user"),
    ),
})

/**
 * The answer of `GET /v1/folder-commands?provider=&folder=` (thread protocol
 * 5.27): the last slash commands of a provider in a folder, for a composer
 * that has no thread yet.
 */
export const folderCommandsAnswerSchema = z.looseObject({
  commands: z.array(slashCommandSchema),
})

export const gitDraftSchema = z.looseObject({
  kind: z.enum(["commit", "pr"]),
  command: z.uuid(),
  state: z.enum(["drafting", "ready", "failed"]),
  subject: z.string().optional(),
  title: z.string().optional(),
  body: z.string().optional(),
  paths: z.array(z.string()).optional(),
  cut: z.array(z.string()).optional(),
  chars: z.number().int().nonnegative().optional(),
  model: z.string().optional(),
})

export const sessionInfoSchema = z.looseObject({
  state: sessionStateSchema,
  reason: z.string().optional(),
  can: capabilitiesSchema,
  options: z.array(sessionOptionSchema),
  queued: z.array(queuedDraftSchema),
  changes: z.union([placeChangesSchema, z.literal("reading")]).optional(),
  // A value that an app cannot read counts as no error, so the frame stays.
  changesError: changesErrorSchema.optional().catch(undefined),
  commands: z.array(slashCommandSchema).optional(),
  commandsKept: z.literal(true).optional(),
  gitDraft: gitDraftSchema.optional().catch(undefined),
})

export const openBlockSchema = z.looseObject({
  step: z.number(),
  kind: z.enum(["text", "thinking"]),
  text: z.string(),
})

export const openToolOutputSchema = z.looseObject({
  step: z.number(),
  toolUseId: z.string(),
  text: z.string(),
  cut: z.boolean(),
})

export const openStateSchema = z.looseObject({
  block: openBlockSchema.nullable(),
  toolOutputs: z.array(openToolOutputSchema),
})

export const segmentEndSchema = z.enum(["succeeded", "failed", "cancelled"])

/**
 * An event of the transcript. A host can add event kinds of its own, so any
 * object with a `type` passes. `checkEvent` tells the known ones apart.
 */
export const sessionEventSchema = z.union([
  userMessageEventSchema,
  z.looseObject({ type: z.string() }),
])

export const sessionFrameSchema = z.union([
  z.looseObject({
    type: z.literal("event"),
    cursor: cursorSchema,
    event: sessionEventSchema,
    segment: z.string().optional(),
  }),
  z.looseObject({
    type: z.literal("delta"),
    kind: z.enum(["text", "thinking"]),
    step: z.number(),
    text: z.string(),
    segment: z.string().optional(),
  }),
  z.looseObject({
    type: z.literal("delta"),
    kind: z.literal("tool"),
    step: z.number(),
    toolUseId: z.string(),
    text: z.string(),
    cut: z.literal(true).optional(),
    segment: z.string().optional(),
  }),
  z.looseObject({
    type: z.literal("delta"),
    kind: z.literal("command"),
    step: z.number(),
    toolUseId: z.string(),
    at: z.number(),
    text: z.string(),
    segment: z.string().optional(),
  }),
  z.looseObject({
    type: z.literal("snapshot"),
    open: openStateSchema,
    segment: z.string().optional(),
  }),
  z.looseObject({ type: z.literal("live"), segment: z.string().optional() }),
  z.looseObject({ ...sessionInfoSchema.shape, type: z.literal("session") }),
  z.looseObject({
    type: z.literal("end"),
    state: segmentEndSchema,
    segment: z.string().optional(),
  }),
  z.looseObject({ type: z.literal("clock"), now: z.number() }),
  z.looseObject({ type: z.literal("reset") }),
  z.looseObject({
    type: z.literal("gap"),
    before: cursorSchema,
    turns: z.number().int().nonnegative(),
  }),
])

// --- The thread events (thread protocol spec 5.2) ----------------------------
// New messages: their types come from these schemas, so they need no proof.

/** Where a thread works. Each part is optional: a thread may have no repository. */
export const threadPlaceSchema = z.looseObject({
  repository: z.string().optional(),
  branch: z.string().optional(),
  folder: z.string().optional(),
  /**
   * The folder is a git worktree that the runner made for the thread
   * (runner spec 5.12): `main` is the main checkout, and `base` the commit
   * that the branch started from.
   */
  worktree: z.looseObject({ main: z.string(), base: z.string() }).optional(),
})
export type ThreadPlace = z.infer<typeof threadPlaceSchema>

/** The first entry of the log of a thread. */
export const threadStartEventSchema = z.looseObject({
  type: z.literal("thread.start"),
  /** The title. A thread that has no title yet leaves it out. */
  title: z.string().optional(),
  /** The id of the runner that owns the thread for its whole life. */
  runner: z.string(),
  place: threadPlaceSchema,
  provider: z.string(),
  model: z.string(),
  effort: z.string().optional(),
  // A free string: the permission mode is an open question of the runner spec.
  permissionMode: z.string(),
  /** The id of the parent thread, for a child thread. */
  parent: z.uuid().optional(),
})
export type ThreadStartEvent = z.infer<typeof threadStartEventSchema>

/**
 * A change of the thread. It holds only the fields that changed. It has no
 * check that one field is set: a newer runner can change a field that this
 * reader does not know, and the event must still pass (rule 7).
 */
export const threadUpdateEventSchema = z.looseObject({
  type: z.literal("thread.update"),
  title: z.string().optional(),
  model: z.string().optional(),
  effort: z.string().optional(),
  permissionMode: z.string().optional(),
  archived: z.boolean().optional(),
  /**
   * `agent` when the agent changed its own mode (Claude Code enters and
   * leaves plan mode by itself), and absent for a change of the owner.
   * Any other value reads as the owner too.
   */
  by: z.string().optional(),
})
export type ThreadUpdateEvent = z.infer<typeof threadUpdateEventSchema>

/**
 * A pull request that the thread linked (tools for threads spec 5.9). The
 * runner writes it once for each pull request of the thread.
 */
export const prLinkEventSchema = z.looseObject({
  type: z.literal("pr.link"),
  /** The repository, as `owner/name`. */
  repository: z.string(),
  number: z.number().int().positive(),
  url: z.string(),
  title: z.string(),
  /**
   * How the thread got it: `open` when a tool of the thread opened it,
   * `link` when a tool linked it, `branch` for an open pull request whose
   * head is the branch of the thread.
   */
  by: z
    .string()
    .pipe(z.enum(["open", "link", "branch", "unknown"]).catch("unknown")),
})
export type PrLinkEvent = z.infer<typeof prLinkEventSchema>

/** The watch cleared the runner's merge when green mark after a push. */
export const prMergeCancelledEventSchema = z.looseObject({
  type: z.literal("pr.merge.cancelled"),
  number: z.number().int().positive(),
})
export type PrMergeCancelledEvent = z.infer<typeof prMergeCancelledEventSchema>

/**
 * The owner stopped a task in the background with `task.stop` (runner spec
 * 5.13). The thread host writes it when the stop took effect, with no turn.
 * Claude Code starts no turn for a stopped task, so the log tells a stop of
 * the owner from a task that ended by itself only by this entry.
 */
export const taskStoppedEventSchema = z.looseObject({
  type: z.literal("task.stopped"),
  /** The id of the task, from `tasks` of the summary. */
  task: z.string(),
  /** The description of the task, as the list gave it. */
  description: z.string(),
})
export type TaskStoppedEvent = z.infer<typeof taskStoppedEventSchema>

/**
 * How long a reader waits for a `task.stop` to take effect before it lets
 * the owner stop the task again.
 */
export const TASK_STOP_WAIT_MS = 15_000

/**
 * How long the thread host holds a second `task.stop` of a task while the
 * first is out: a double click sends one stop. It is shorter than
 * `TASK_STOP_WAIT_MS`, so a stop that the reader lets the owner send again
 * always reaches the agent, also when the first stop reached the host late.
 */
export const TASK_STOP_RESEND_MS = 10_000

/** A task that `tasks.ended` names: the fields of a summary task but its start. */
export const endedTaskSchema = z.looseObject({
  id: z.string(),
  /** `shell` or `agent`. A reader shows another value as a task with no kind. */
  kind: z.string(),
  description: z.string(),
})
export type EndedTask = z.infer<typeof endedTaskSchema>

/**
 * A new agent process ended the live query and its tasks in the background
 * (runner spec 5.13). The thread host writes it with no turn, so the owner
 * sees why a task went away. `reason`:
 * - `option`: an option change that needs a new process; `options` names it.
 * - `session`: a message asked for a fresh session (`TurnSetup`).
 * - `refused`: Claude Code refused an option change of the live query.
 * - `folder`: a link took the place of the folder of the copies.
 * - `trust`: the owner took the trust mark of the folder back.
 * - `resume`: a resume of another saved session ended the live query.
 * - `other`: the live query could not take the next message.
 * A reader shows a reason that it does not know as a new process with no
 * reason.
 */
export const tasksEndedEventSchema = z.looseObject({
  type: z.literal("tasks.ended"),
  reason: z.string(),
  /** For `option`: the options that waited for the new process, as `model`. */
  options: z.array(z.string()).optional(),
  tasks: z.array(endedTaskSchema),
})
export type TasksEndedEvent = z.infer<typeof tasksEndedEventSchema>

/**
 * The line of a reminder (automations spec 5.6). The runner writes it for a
 * `reminder.post` of the hub, with no turn, and no model runs. The `at` of
 * the entry is the time that the line came to the thread. It is later than
 * `dueAt` when the runner was away.
 */
export const reminderEventSchema = z.looseObject({
  type: z.literal("reminder"),
  text: z.string(),
  /** The due time, in ms on the clock of the hub. */
  dueAt: z.number(),
  /** The id of the automation. */
  automation: z.string(),
  /** The name of the automation when it fired. */
  name: z.string(),
})
export type ReminderEvent = z.infer<typeof reminderEventSchema>

/**
 * The most characters of a prompt that an `automation.link` entry keeps. A
 * prompt has up to 10,000, and two of them can pass the limit of an entry.
 */
export const AUTOMATION_LINK_PROMPT_MAX = 2000

/**
 * The fields of an automation at one moment (automations spec 5.12), as an
 * `automation.link` entry keeps them. They have the names of the API
 * (`automationSchema`), and each one is loose, so an older app reads the
 * entry of a newer runner.
 */
export const automationFieldsSchema = z.looseObject({
  /** `reminder` or `run`. */
  kind: z.string(),
  name: z.string(),
  /** At most `AUTOMATION_LINK_PROMPT_MAX` characters: an entry has a limit. */
  prompt: z.string(),
  trigger: z.looseObject({ kind: z.string() }),
  /** The trigger in words, with its zone. */
  words: z.string(),
  /** `active`, `paused` or `ended`. */
  state: z.string(),
  /** The next due times after the act, in ms. Empty while it does not fire. */
  next: z.array(z.number()),
  runner: z.string().nullable(),
  place: threadPlaceSchema.nullable(),
  result: z.string().nullable(),
  thread: z.string().nullable(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  effort: z.string().nullable(),
  permissionMode: z.string().nullable(),
  quiet: z.boolean().nullable(),
  dailyCap: z.number().nullable(),
})
export type AutomationFields = z.infer<typeof automationFieldsSchema>

/**
 * A tool of the thread made or changed an automation (automations spec
 * 5.12). The runner writes it in the turn of the call, after the service took
 * the change. The entry can come after the end of that turn, when the turn
 * stopped while the service answered. The thread shows the receipt from it.
 */
export const automationLinkEventSchema = z.looseObject({
  type: z.literal("automation.link"),
  /** The id of the automation. */
  automation: z.string(),
  /** A reader shows an act that it does not know as a change. */
  act: z
    .string()
    .pipe(
      z
        .enum(["made", "changed", "paused", "resumed", "deleted"])
        .catch("changed"),
    ),
  /** The fields after the act. */
  after: automationFieldsSchema,
  /** The fields before it. Absent for `made`. */
  before: automationFieldsSchema.optional(),
  /** The tool call that did it, when the agent named it. */
  toolUseId: z.string().optional(),
})
export type AutomationLinkEvent = z.infer<typeof automationLinkEventSchema>

/**
 * The most bytes of the note of an automation (automations spec 5.8), as
 * UTF-8. Each run reads it whole in its first message.
 */
export const AUTOMATION_NOTE_MAX_BYTES = 4096

/**
 * The agent of a run left a note for the next run of the same automation
 * (automations spec 5.8). The runner writes it in the turn of the call, while
 * that turn runs. A turn can hold more than one, and the last one counts.
 * The run tracker of the hub stores it when the run ends.
 */
export const automationNoteEventSchema = z.looseObject({
  type: z.literal("automation.note"),
  /** The id of the automation. */
  automation: z.string(),
  /** Words of an agent, not of the owner. */
  text: z.string(),
})
export type AutomationNoteEvent = z.infer<typeof automationNoteEventSchema>

/** The most fields of one secret card (secret prompt spec 5.2). */
export const SECRET_FIELDS_MAX = 8

/**
 * One field of a secret card: one value that the owner types into one
 * single-line input (secret prompt spec 5.3).
 */
export const secretFieldSchema = z.looseObject({
  /** The key of the value in the answer, and the name of its file. */
  name: z.string(),
  label: z.string(),
  placeholder: z.string().optional(),
  /** False shows what the owner types. */
  secret: z.boolean(),
  /** True lets the owner leave the field empty. */
  optional: z.boolean(),
})
export type SecretField = z.infer<typeof secretFieldSchema>

/**
 * A tool asks the owner for a secret in a private card (secret prompt spec
 * 5.3). The event holds what is asked and why, and the public key of this
 * one request. It never holds a value: the answer comes sealed to the key.
 */
export const secretRequestEventSchema = z.looseObject({
  type: z.literal("secret.request"),
  id: z.string(),
  step: z.number().nullable(),
  toolUseId: z.string(),
  label: z.string(),
  reason: z.string(),
  url: z.string().optional(),
  fields: z.array(secretFieldSchema).min(1).max(SECRET_FIELDS_MAX),
  /** The public key of this one request, base64url. Not a secret. */
  key: z.string(),
  state: z.literal("pending"),
})
export type SecretRequestEvent = z.infer<typeof secretRequestEventSchema>

/**
 * Closes a secret card. It holds the names of the fields that got a value,
 * never a value. `cancelled` covers the end of the turn, the time limit and
 * a restart of the runner.
 */
export const secretUpdateEventSchema = z.looseObject({
  type: z.literal("secret.update"),
  id: z.string(),
  state: z.enum(["given", "declined", "cancelled"]),
  /** The names of the fields that got a value. Empty unless `given`. */
  given: z.array(z.string()),
})
export type SecretUpdateEvent = z.infer<typeof secretUpdateEventSchema>

/** The most characters of the reason of a quiet run. */
export const QUIET_REASON_MAX = 200

/**
 * The agent of an automation called `quiet`: it has nothing to report
 * (automations spec 5.7). The runner writes it in the turn of the call. The
 * run is quiet only when it also ends well and asks nothing (`foldQuiet`).
 */
export const automationQuietEventSchema = z.looseObject({
  type: z.literal("automation.quiet"),
  /** The id of the automation. */
  automation: z.string(),
  reason: z.string(),
})
export type AutomationQuietEvent = z.infer<typeof automationQuietEventSchema>

export type ThreadEvent =
  | ThreadStartEvent
  | ThreadUpdateEvent
  | PrLinkEvent
  | PrMergeCancelledEvent
  | RestartFailedEvent
  | TaskStoppedEvent
  | TasksEndedEvent
  | ReminderEvent
  | AutomationLinkEvent
  | AutomationNoteEvent
  | SecretRequestEvent
  | SecretUpdateEvent
  | AutomationQuietEvent

// --- The run stream (stream.ts) ---------------------------------------------

export const runStateSchema = z.enum([
  "queued",
  "running",
  "waiting",
  "succeeded",
  "failed",
  "cancelled",
])

export const apiOutputFormatSchema = z.enum(["text", "terminal", "diff"])

export const apiRunDeltaSchema = z.looseObject({
  type: z.enum(["text.delta", "thinking.delta"]),
  step: z.number(),
  text: z.string(),
  snapshot: z.literal(true).optional(),
})

export const apiLoggedSchema = z.looseObject({ loggedAt: z.number() })

export const apiClockSchema = z.looseObject({
  type: z.literal("clock"),
  now: z.number(),
})

export const apiStepStartSchema = z.intersection(
  stepStartEventSchema,
  z.looseObject({ seq: z.number(), output: apiOutputFormatSchema.optional() }),
)

export const apiToolInputSchema = z.looseObject({
  ...toolInputEventSchema.shape,
  seq: z.number(),
  limitSec: z.number().optional(),
})

export const apiToolOutputSchema = z.looseObject({
  type: z.literal("tool.output"),
  step: z.number(),
  toolUseId: z.string(),
  text: z.string(),
  snapshot: z.literal(true).optional(),
  cut: z.literal(true).optional(),
})

export const apiCommandDeltaSchema = z.looseObject({
  type: z.literal("command.delta"),
  step: z.number(),
  toolUseId: z.string(),
  at: z.number(),
  text: z.string(),
})

export const apiRunEndSchema = z.looseObject({
  type: z.literal("end"),
  state: segmentEndSchema,
})

export const apiSnapshotSchema = z.looseObject({
  type: z.literal("snapshot"),
  open: openStateSchema,
})

export const apiLiveSchema = z.looseObject({ type: z.literal("live") })

export const apiSessionSchema = z.looseObject({
  ...sessionInfoSchema.shape,
  type: z.literal("session"),
})

export const apiResetSchema = z.looseObject({ type: z.literal("reset") })

// The tail read (thread protocol spec 5.13): the first frame of a stream
// with `tail=` that does not reach `seq` 1.
export const apiGapSchema = z.looseObject({
  type: z.literal("gap"),
  before: cursorSchema,
  turns: z.number().int().nonnegative(),
})

// --- The checks -------------------------------------------------------------

/** An event of a type that this reader does not know (spec rule 7). */
export type UnknownEvent = { type: string; [key: string]: unknown }

/** A stored event, a user message of the session stream, or a thread event. */
export type KnownEvent = StoredEventBody | UserMessageEvent | ThreadEvent

/**
 * - known: the type is known and the event fits its schema.
 * - unknown: the type is not known. The reader keeps the event and skips it.
 * - invalid: the type is known and the event does not fit, or the value has
 *   no string `type`.
 */
export type EventCheck =
  | { status: "known"; event: KnownEvent }
  | { status: "unknown"; event: UnknownEvent }
  | { status: "invalid"; error: z.ZodError }

// A Map, not an object: a type such as `constructor` or `__proto__` must not
// find a member of `Object.prototype`.
const knownEventSchemas = new Map<string, z.ZodType>([
  ...Object.entries(storedEventSchemas),
  ["user.message", userMessageEventSchema],
  ["thread.start", threadStartEventSchema],
  ["thread.update", threadUpdateEventSchema],
  ["pr.link", prLinkEventSchema],
  ["pr.merge.cancelled", prMergeCancelledEventSchema],
  ["restart.failed", restartFailedEventSchema],
  ["task.stopped", taskStoppedEventSchema],
  ["tasks.ended", tasksEndedEventSchema],
  ["reminder", reminderEventSchema],
  ["automation.link", automationLinkEventSchema],
  ["automation.note", automationNoteEventSchema],
  ["secret.request", secretRequestEventSchema],
  ["secret.update", secretUpdateEventSchema],
  ["automation.quiet", automationQuietEventSchema],
])

const typedSchema = z.looseObject({ type: z.string() })

/**
 * Checks an incoming event: a stored event, or an `event` of a frame. The
 * parsed event keeps fields that no schema names, such as `seq` or `loggedAt`.
 */
export function checkEvent(value: unknown): EventCheck {
  const typed = typedSchema.safeParse(value)
  if (!typed.success) return { status: "invalid", error: typed.error }
  const schema = knownEventSchemas.get(typed.data.type)
  if (schema === undefined) {
    return { status: "unknown", event: value as UnknownEvent }
  }
  const parsed = schema.safeParse(value)
  return parsed.success
    ? { status: "known", event: parsed.data as KnownEvent }
    : { status: "invalid", error: parsed.error }
}

// --- The proofs -------------------------------------------------------------
// Each line fails tsc when a type and its schema differ in either direction:
// a field that is added, removed or changed on one side only. A union or an
// intersection is made flat on both sides first. Each schema is loose, so its
// type has an index signature of `unknown` at every level. `Plain` drops that
// signature on both sides. It keeps a signature of any other type, as in
// `JsonObject`.

type Plain<T> = T extends readonly (infer E)[]
  ? Plain<E>[]
  : T extends object
    ? {
        [
          K in keyof T as string extends K
            ? unknown extends T[K]
              ? never
              : K
            : K
        ]: Plain<T[K]>
      }
    : T
type Same<A, B> =
  (<T>() => T extends Plain<A> ? 1 : 2) extends <T>() => T extends Plain<B>
    ? 1
    : 2
    ? true
    : false

/** True when the type `A` and the output of the schema `S` are the same. */
export type Proof<A, S extends z.ZodType> =
  Same<A, z.infer<S>> extends true ? true : false

/** Fails tsc unless `T` is `true`. */
export type Expect<T extends true> = T

export type SchemaProofs = [
  Expect<Proof<StepKind, typeof stepKindSchema>>,
  Expect<Proof<StepStatus, typeof stepStatusSchema>>,
  Expect<Proof<TokenCounts, typeof tokenCountsSchema>>,
  Expect<Proof<AttachmentRef, typeof attachmentRefSchema>>,
  Expect<Proof<ApprovalState, typeof approvalStateSchema>>,
  Expect<Proof<ApprovalField, typeof approvalFieldSchema>>,
  Expect<Proof<ApprovalOptionKind, typeof approvalOptionKindSchema>>,
  Expect<Proof<ApprovalOption, typeof approvalOptionSchema>>,
  Expect<Proof<ApprovalPullRequest, typeof approvalPullRequestSchema>>,
  Expect<Proof<ChangeSummary, typeof changeSummarySchema>>,
  Expect<Proof<FileChange, typeof fileChangeSchema>>,
  Expect<Proof<SandboxState, typeof sandboxStateSchema>>,
  Expect<Proof<NetworkLevel, typeof networkLevelSchema>>,
  Expect<Proof<CheckStepState, typeof checkStepStateSchema>>,
  Expect<Proof<CheckStepRecord, typeof checkStepRecordSchema>>,
  Expect<Proof<RunStartEvent, typeof runStartEventSchema>>,
  Expect<Proof<StepStartEvent, typeof stepStartEventSchema>>,
  Expect<Proof<StepEndEvent, typeof stepEndEventSchema>>,
  Expect<Proof<ToolInputEvent, typeof toolInputEventSchema>>,
  Expect<Proof<ToolResultEvent, typeof toolResultEventSchema>>,
  Expect<Proof<ApprovalRequestEvent, typeof approvalRequestEventSchema>>,
  Expect<Proof<StepUsageEvent, typeof stepUsageEventSchema>>,
  Expect<Proof<CostEvent, typeof costEventSchema>>,
  Expect<Proof<RateLimitSampleEvent, typeof rateLimitSampleEventSchema>>,
  Expect<Proof<PlanEvent, typeof planEventSchema>>,
  Expect<Proof<ResultEvent, typeof resultEventSchema>>,
  Expect<Proof<BackgroundAgentsEvent, typeof backgroundAgentsEventSchema>>,
  Expect<Proof<MirrorErrorEvent, typeof mirrorErrorEventSchema>>,
  Expect<Proof<SteerEvent, typeof steerEventSchema>>,
  Expect<Proof<SteerReadEvent, typeof steerReadEventSchema>>,
  Expect<Proof<SteerRemoveEvent, typeof steerRemoveEventSchema>>,
  Expect<Proof<SteerDropEvent, typeof steerDropEventSchema>>,
  Expect<Proof<SteerNowEvent, typeof steerNowEventSchema>>,
  Expect<Proof<NoteEvent, typeof noteEventSchema>>,
  Expect<Proof<RunCancelEvent, typeof runCancelEventSchema>>,
  Expect<Proof<TextPart, typeof textPartSchema>>,
  Expect<Proof<ApprovalParts, typeof approvalPartsSchema>>,
  Expect<Proof<ApprovalEvent, typeof approvalEventSchema>>,
  Expect<Proof<ApprovalUpdateEvent, typeof approvalUpdateEventSchema>>,
  Expect<Proof<QuestionState, typeof questionStateSchema>>,
  Expect<Proof<QuestionOption, typeof questionOptionSchema>>,
  Expect<Proof<QuestionItem, typeof questionItemSchema>>,
  Expect<Proof<QuestionReply, typeof questionReplySchema>>,
  Expect<Proof<QuestionEvent, typeof questionEventSchema>>,
  Expect<Proof<QuestionUpdateEvent, typeof questionUpdateEventSchema>>,
  Expect<Proof<ModelRefusalEvent, typeof modelRefusalEventSchema>>,
  Expect<Proof<ModelSpendEvent, typeof modelSpendEventSchema>>,
  Expect<Proof<SandboxEvent, typeof sandboxEventSchema>>,
  Expect<Proof<SandboxNetworkEvent, typeof sandboxNetworkEventSchema>>,
  Expect<Proof<SandboxProfileEvent, typeof sandboxProfileEventSchema>>,
  Expect<Proof<ChatShowEvent, typeof chatShowEventSchema>>,
  Expect<Proof<CheckEvent, typeof checkEventSchema>>,
  Expect<Proof<ServiceLineEvent, typeof serviceLineEventSchema>>,
  Expect<Proof<StoredEventBody, typeof storedEventBodySchema>>,
  Expect<Proof<StoredEvent, typeof storedEventSchema>>,
  Expect<Proof<TextDeltaEvent, typeof textDeltaEventSchema>>,
  Expect<Proof<ThinkingDeltaEvent, typeof thinkingDeltaEventSchema>>,
  Expect<Proof<ToolOutputEvent, typeof toolOutputEventSchema>>,
  Expect<Proof<CommandDeltaEvent, typeof commandDeltaEventSchema>>,
  Expect<Proof<DeltaEvent, typeof deltaEventSchema>>,
  Expect<Proof<PlatformEvent, typeof platformEventSchema>>,
  Expect<Proof<Cursor, typeof cursorSchema>>,
  Expect<Proof<SessionState, typeof sessionStateSchema>>,
  Expect<Proof<Capabilities, typeof capabilitiesSchema>>,
  Expect<Proof<SessionOption, typeof sessionOptionSchema>>,
  Expect<Proof<TextAnchor, typeof textAnchorSchema>>,
  Expect<Proof<DiffAnchor, typeof diffAnchorSchema>>,
  Expect<Proof<PageAnchor, typeof pageAnchorSchema>>,
  Expect<Proof<OtherAnchor, typeof otherAnchorSchema>>,
  Expect<Proof<Anchor, typeof anchorSchema>>,
  Expect<Proof<Note, typeof noteSchema>>,
  Expect<Proof<Draft, typeof draftSchema>>,
  Expect<Proof<QueuedDraft, typeof queuedDraftSchema>>,
  Expect<Proof<ThreadFrom, typeof threadFromSchema>>,
  Expect<Proof<WatchFrom, typeof watchFromSchema>>,
  Expect<Proof<DeviceFrom, typeof deviceFromSchema>>,
  Expect<Proof<AutomationFrom, typeof automationFromSchema>>,
  Expect<Proof<OtherFrom, typeof otherFromSchema>>,
  Expect<Proof<MessageFrom, typeof messageFromSchema>>,
  Expect<Proof<UserMessageEvent, typeof userMessageEventSchema>>,
  Expect<Proof<PlaceFile, typeof placeFileSchema>>,
  Expect<Proof<PlaceFileList, typeof placeFileListSchema>>,
  Expect<Proof<PlaceChanges, typeof placeChangesSchema>>,
  Expect<Proof<ChangesError, typeof changesErrorSchema>>,
  Expect<Proof<SessionInfo, typeof sessionInfoSchema>>,
  Expect<Proof<GitDraft, typeof gitDraftSchema>>,
  Expect<Proof<SlashCommand, typeof slashCommandSchema>>,
  Expect<Proof<OpenBlock, typeof openBlockSchema>>,
  Expect<Proof<OpenToolOutput, typeof openToolOutputSchema>>,
  Expect<Proof<OpenState, typeof openStateSchema>>,
  Expect<Proof<SegmentEnd, typeof segmentEndSchema>>,
  Expect<Proof<SessionEvent, typeof sessionEventSchema>>,
  Expect<Proof<SessionFrame, typeof sessionFrameSchema>>,
  Expect<Proof<RunState, typeof runStateSchema>>,
  Expect<Proof<ApiOutputFormat, typeof apiOutputFormatSchema>>,
  Expect<Proof<ApiRunDelta, typeof apiRunDeltaSchema>>,
  Expect<Proof<ApiLogged, typeof apiLoggedSchema>>,
  Expect<Proof<ApiClock, typeof apiClockSchema>>,
  Expect<Proof<ApiStepStart, typeof apiStepStartSchema>>,
  Expect<Proof<ApiToolInput, typeof apiToolInputSchema>>,
  Expect<Proof<ApiToolOutput, typeof apiToolOutputSchema>>,
  Expect<Proof<ApiCommandDelta, typeof apiCommandDeltaSchema>>,
  Expect<Proof<ApiRunEnd, typeof apiRunEndSchema>>,
  Expect<Proof<ApiSnapshot, typeof apiSnapshotSchema>>,
  Expect<Proof<ApiLive, typeof apiLiveSchema>>,
  Expect<Proof<ApiSession, typeof apiSessionSchema>>,
  Expect<Proof<ApiReset, typeof apiResetSchema>>,
  Expect<Proof<ApiGap, typeof apiGapSchema>>,
]

// Protocol issue 08: the cut of an event over the size limit (spec 5.15).
/**
 * One cut string of an event: its path, its size and the file of the whole
 * string. Each event may carry `cut`, a list of them. The event schemas are
 * loose, so a reader that does not know `cut` keeps it and shows the cut
 * text, with its cut line (rule 7).
 */
export const cutSchema = z.looseObject({
  path: z.array(z.union([z.string(), z.number().int().nonnegative()])),
  bytes: z.number().int().nonnegative(),
  file: z.string().nullable(),
})

export const cutsSchema = z.array(cutSchema)

export type CutProofs = [Expect<Proof<Cut, typeof cutSchema>>]

/** The cuts of an event. A missing or invalid list reads as none. */
export function cutsOf(event: object): Cut[] {
  if (!("cut" in event)) return []
  const parsed = cutsSchema.safeParse(event.cut)
  return parsed.success ? parsed.data : []
}
