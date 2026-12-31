// The commands that change a thread, and their receipts (thread protocol spec
// 5.5). An app changes a thread only with a command. The sender makes the id
// of each command, so a retry of the same command has one effect (rule 6).
//
// The rules here are pure functions: no I/O, no clock. The runner keeps the
// receipts of a thread and calls them for each command that it takes.
import { z } from "zod"

import { folderBranchSchema } from "./folder-branch"
import { checkReplies, type QuestionView } from "./question"
import {
  commitShaSchema,
  draftSchema,
  messageFromSchema,
  questionReplySchema,
  threadPlaceSchema,
  turnOptionsSchema,
} from "./schema"
import { PLACE_FILES_CAP } from "./session"
import { titleSchema } from "./title"

// A reader keeps the fields it does not know (rule 7), so a store that
// keeps a parsed command keeps a newer optional field. Each schema of a
// command, and each object in one, is loose. The draft and its attachments
// come from `./schema`, which proves them against their types, and so does
// the place, which `thread.start` shares.
const base = {
  /** The id of the command. The sender makes it. */
  id: z.uuid(),
  /**
   * The id of the thread. For `thread.create` and `thread.branch`, the sender
   * makes it too.
   */
  thread: z.uuid(),
}

/** How a message goes in while a turn runs. */
export const sendHowSchema = z.enum(["auto", "steer", "interrupt"])
export type SendHow = z.infer<typeof sendHowSchema>

export const threadCreateSchema = z.looseObject({
  ...base,
  type: z.literal("thread.create"),
  /** The id of the runner that owns the thread for its whole life. */
  runner: z.string(),
  place: threadPlaceSchema,
  provider: z.string(),
  model: z.string(),
  effort: z.string().optional(),
  /**
   * A free string: the permission mode is an open question of the runner
   * spec. With none, the runner takes the `defaultMode` of the provider and
   * writes it on `thread.start` (spec 5.20).
   */
  permissionMode: z.string().optional(),
  message: draftSchema,
  /**
   * The title. The runner copies it to `thread.start`. With none, the
   * thread takes its title as today.
   */
  title: z.string().trim().min(1).optional(),
  /** The id of the parent thread, for a child thread. */
  parent: z.uuid().optional(),
  /**
   * Who sent the first message, when it is not the owner. Only the tool
   * server and the watch set it (tools for threads spec 5.8). The door
   * sets the `device` kind on a message of the owner, and the clock the
   * `automation` kind (automations spec 5.4).
   */
  from: messageFromSchema.optional(),
  /**
   * Run the thread in a new git worktree of the repository of the folder
   * (runner spec 5.12). `branch` names the branch: a branch that exists is
   * checked out as it is. With none, the runner names a new one. `base` is
   * a commit or a ref of the place to start a new branch from. With none,
   * the runner fetches the default branch of `origin` and starts from it.
   * With no `worktree`, the thread runs in the folder of the place.
   */
  worktree: z
    .looseObject({
      branch: z.string().min(1).optional(),
      base: z.string().min(1).optional(),
    })
    .optional(),
  /**
   * What the branch chip showed at the press of Send, next to `worktree`
   * (spec 5.27). The runner checks it as the last step before it makes the
   * thread, and refuses with `place_moved`. With none, it checks nothing.
   */
  expects: z
    .looseObject({
      /** False: the place was the default, and the owner picked none. */
      picked: z.boolean(),
      /**
       * The branch that the chip named: of the checkout, or its short commit
       * on a detached head, or the default base of a new worktree.
       */
      branch: z.string().optional(),
    })
    .optional(),
})

/**
 * "Branch from here": makes a new thread that holds the conversation of
 * another thread before one message of it (edit and branch spec 5). The new
 * thread takes the place, the agent and the settings of that thread as they
 * are now, and has no first message. That thread does not change. Send it
 * only for a thread whose `can.branch` is true and a message with
 * `branchable`.
 */
export const threadBranchSchema = z.looseObject({
  ...base,
  type: z.literal("thread.branch"),
  /**
   * The id of the thread that holds the message. Not `from`: on a command
   * that is the sender.
   */
  source: z.uuid(),
  /** The `seq` of the `user.message` in that thread. */
  entry: z.number().int().positive(),
})
export type ThreadBranch = z.infer<typeof threadBranchSchema>

export const messageSendSchema = z.looseObject({
  ...base,
  type: z.literal("message.send"),
  draft: draftSchema,
  how: sendHowSchema,
  /**
   * Who sent the message, when it is not the owner. Only the tool server
   * and the watch set it (tools for threads spec 5.8). The door sets the
   * `device` kind on a message of the owner, and the clock the `automation`
   * kind (automations spec 5.4).
   */
  from: messageFromSchema.optional(),
  /**
   * `fresh`: the turn of the message starts a new session of the provider
   * in the same thread (automations spec 5.4). Such a message never steers.
   * Send it only to a runner whose `hello` names the feature `turn.setup`:
   * an older one drops the field, and the turn would see the old session.
   */
  session: z.literal("fresh").optional(),
  /**
   * The model, the effort and the permission mode of this one turn, in
   * place of those of the thread. The same feature covers it.
   */
  options: turnOptionsSchema.optional(),
})

export const queueRemoveSchema = z.looseObject({
  ...base,
  type: z.literal("queue.remove"),
  /** The id of the queued message. */
  queued: z.string(),
})

/**
 * Sends a queued message into the turn that runs, in place of the wait for
 * its end. Only a thread whose `can.send` says `whileBusy: "steer"` takes it.
 */
export const queueSteerSchema = z.looseObject({
  ...base,
  type: z.literal("queue.steer"),
  /** The id of the queued message. */
  queued: z.string(),
})

export const turnCancelSchema = z.looseObject({
  ...base,
  type: z.literal("turn.cancel"),
  /** The turn to cancel. A turn that has ended refuses it. */
  turn: z.string(),
})

export const turnRetrySchema = z.looseObject({
  ...base,
  type: z.literal("turn.retry"),
})

/** The longest option id that `approval.answer` takes. */
export const MAX_OPTION_ID_LENGTH = 200

export const approvalAnswerSchema = z.looseObject({
  ...base,
  type: z.literal("approval.answer"),
  /** The approval to answer. One that has an answer already refuses it. */
  approval: z.string(),
  /**
   * The two answers of today, or the id of an option of the approval. An id
   * that the approval does not offer is refused (spec 5.2).
   */
  answer: z.union([
    z.enum(["approve", "deny"]),
    z.looseObject({ option: z.string().min(1).max(MAX_OPTION_ID_LENGTH) }),
  ]),
  note: z.string().optional(),
})

export const questionAnswerSchema = z.looseObject({
  ...base,
  type: z.literal("question.answer"),
  /** The question event to answer. One that has closed refuses it. */
  question: z.string(),
  /**
   * `skip`, or one reply for each question of the event, in its order. The
   * agent gets a skip as a refusal of its call, and goes on. A reply
   * `{ skipped: true }` skips one question and answers the others.
   */
  answer: z.union([
    z.literal("skip"),
    z.looseObject({ answers: z.array(questionReplySchema).min(1).max(4) }),
  ]),
})

export const optionSetSchema = z.looseObject({
  ...base,
  type: z.literal("option.set"),
  option: z.string(),
  value: z.string(),
})

export const threadUpdateSchema = z
  .looseObject({
    ...base,
    type: z.literal("thread.update"),
    title: titleSchema.optional(),
    archived: z.boolean().optional(),
  })
  .refine((c) => c.title !== undefined || c.archived !== undefined, {
    message: "A thread.update changes the title or the archived mark.",
  })

export const taskStopSchema = z.looseObject({
  ...base,
  type: z.literal("task.stop"),
  /**
   * The id of a task in the background, from `tasks` of the summary. A
   * task that the list no longer holds gets a receipt with no effect.
   */
  task: z.string(),
})

/**
 * Puts a thread out of the active list as done, or takes it back (thread
 * sections spec 4.2). State of the reader: it writes no entry, so `seq`,
 * `lastAt` and the seen mark stay. A command to a parent does the same to
 * each child that is not archived.
 */
export const threadSettleSchema = z.looseObject({
  ...base,
  type: z.literal("thread.settle"),
  settled: z.boolean(),
  /** The time of the settle, in ms. With none, now. */
  at: z.number().int().nonnegative().optional(),
})

/**
 * Snoozes a thread until a time, or wakes it with null (thread sections spec
 * 4.2). As a settle, it writes no entry, and a command to a parent does the
 * same to each child that is not archived.
 */
export const threadSnoozeSchema = z.looseObject({
  ...base,
  type: z.literal("thread.snooze"),
  /** When the snooze ends, in ms. Null ends it now. */
  until: z.number().int().nonnegative().nullable(),
})

export const threadDeleteSchema = z.looseObject({
  ...base,
  type: z.literal("thread.delete"),
})

/** The longest text of a reminder, in characters. */
export const REMINDER_TEXT_MAX = 200

/**
 * The line of a reminder (automations spec 5.6). The clock of the runner
 * sends it, never an app. The runner writes one `reminder` entry with no
 * turn, and starts nothing.
 */
export const reminderPostSchema = z.looseObject({
  ...base,
  type: z.literal("reminder.post"),
  text: z.string().min(1).max(REMINDER_TEXT_MAX),
  /** The due time, in ms on the clock of the sender. */
  dueAt: z.number().int().nonnegative(),
  /** The automation that fired, and its name then. */
  automation: z.looseObject({ id: z.uuid(), name: z.string() }),
})
export type ReminderPost = z.infer<typeof reminderPostSchema>

const pullRequestBase = {
  ...base,
  /** The repository of the pull request, as `owner/name`. */
  repository: z.string(),
  /** The number of the pull request. */
  number: z.number().int().positive(),
}

export const prMergeSchema = z.looseObject({
  ...pullRequestBase,
  type: z.literal("pr.merge"),
  /**
   * - now: merge it now.
   * - green: merge it when its checks pass.
   * - off: take back "merge when green".
   */
  when: z.enum(["now", "green", "off"]),
  /**
   * The head commit that the owner saw. The runner merges only that commit,
   * so a later push does not merge unseen.
   */
  head: commitShaSchema.optional(),
})

export const prReadySchema = z.looseObject({
  ...pullRequestBase,
  type: z.literal("pr.ready"),
})

export const prFixSchema = z.looseObject({
  ...pullRequestBase,
  type: z.literal("pr.fix"),
  /** Turns auto-fix of the pull request on or off. */
  on: z.boolean(),
  /**
   * Who turned it, when it is not the owner. Only the tool server sets it:
   * the app socket refuses `from`. Only the owner's on starts the tries
   * of the pull request again from 0.
   */
  from: messageFromSchema.optional(),
})

/**
 * The owner's git buttons (owner git spec 5.2 to 5.4). The runner refuses
 * each one while a turn runs or waits with `turn_running`, and a `head` that
 * is not the `HEAD` of the place now with `head_moved`.
 */

/** Asks for a drafted commit message or pull request text: `gitDraft`. */
export const gitDraftCommandSchema = z.looseObject({
  ...base,
  type: z.literal("git.draft"),
  kind: z.enum(["commit", "pr"]),
  /** For a commit: the ticked paths, from the top of the work tree. */
  paths: z.array(z.string().min(1)).min(1).max(PLACE_FILES_CAP).optional(),
})

/** The longest message of an owner commit, in characters. */
export const COMMIT_MESSAGE_MAX = 65_536

/** Commits the ticked paths with the owner's message. */
export const gitCommitSchema = z.looseObject({
  ...base,
  type: z.literal("git.commit"),
  paths: z.array(z.string().min(1)).min(1).max(PLACE_FILES_CAP),
  message: z
    .string()
    .max(
      COMMIT_MESSAGE_MAX,
      `The message is longer than ${COMMIT_MESSAGE_MAX} characters.`,
    )
    .regex(/\S/, "The message is empty.")
    // Git cannot store a NUL in a commit message: `commit-tree` fails.
    .refine(
      (message) => !message.includes("\0"),
      "The message holds a NUL character, and git cannot store it.",
    ),
  /** The full id of `HEAD` that the owner saw. */
  head: commitShaSchema,
})

/** Pushes the current branch, as the agent push does. */
export const gitPushSchema = z.looseObject({
  ...base,
  type: z.literal("git.push"),
  head: commitShaSchema,
})

/**
 * Opens a pull request for the current branch, through the path of the
 * agent's `pr_open` tool. It names no pull request, and the watch does
 * not run it.
 */
export const prCreateSchema = z.looseObject({
  ...base,
  type: z.literal("pr.create"),
  title: z.string().regex(/\S/, "The title is empty."),
  body: z.string(),
  /** Opens the pull request as a draft. */
  draft: z.boolean(),
  head: commitShaSchema,
})

export const commandSchema = z.discriminatedUnion("type", [
  threadCreateSchema,
  threadBranchSchema,
  messageSendSchema,
  queueRemoveSchema,
  queueSteerSchema,
  turnCancelSchema,
  turnRetrySchema,
  approvalAnswerSchema,
  questionAnswerSchema,
  optionSetSchema,
  threadUpdateSchema,
  threadSettleSchema,
  threadSnoozeSchema,
  threadDeleteSchema,
  prMergeSchema,
  prReadySchema,
  prFixSchema,
  taskStopSchema,
  gitDraftCommandSchema,
  gitCommitSchema,
  gitPushSchema,
  prCreateSchema,
  reminderPostSchema,
])

/**
 * The sentence of a refused command. An invalid answer reaches the owner in
 * the question card, and an invalid commit message in the commit box.
 */
export function commandErrorMessage(body: unknown, error: z.ZodError): string {
  if (typeof body !== "object" || body === null || !("type" in body)) {
    return error.message
  }
  if (body.type === "git.commit") {
    // A message that a rule of the schema refuses gets the sentence of that
    // rule, not the JSON. A missing message or one of another type has no
    // sentence: the app never sends one.
    const message = error.issues.find(
      (issue) =>
        issue.path.length === 1 &&
        issue.path[0] === "message" &&
        (issue.code === "custom" ||
          issue.code === "too_big" ||
          issue.code === "invalid_format"),
    )
    return message?.message ?? error.message
  }
  if (body.type !== "question.answer") return error.message
  const length = error.issues.find(
    (issue) => issue.code === "custom" && issue.path.at(-1) === "text",
  )
  return (
    length?.message ??
    "Choose an option, enter a nonblank answer or skip the question."
  )
}

export type Command = z.infer<typeof commandSchema>

/** Why the runner refused a command. */
export const refusalSchema = z.looseObject({
  /** A code that a program reads. The list only grows (rule 7). */
  code: z.string(),
  /** A sentence for the owner. */
  message: z.string(),
  /** With `place_moved`: the answer of `/v1/folder-branch` now. */
  branch: folderBranchSchema.nullable().optional(),
})
export type Refusal = z.infer<typeof refusalSchema>

/**
 * The codes of the refusals of a thread, and of the errors that name a
 * thread or a file. This file decides the first five.
 */
export const REFUSAL = {
  /** The id of a known command came again with another body. */
  idReused: "id_reused",
  /** The approval does not exist in the thread. */
  approvalUnknown: "approval_unknown",
  /** The approval has an answer already. */
  approvalAnswered: "approval_answered",
  /** The turn has ended, or never ran. */
  turnEnded: "turn_ended",
  /** The command type is not one that this runner knows. */
  commandUnknown: "command_unknown",
  /** The queued message has started a turn, or was removed. */
  queuedUnknown: "queued_unknown",
  /** The question does not exist in the thread. */
  questionUnknown: "question_unknown",
  /** The question has an answer, a skip or a cancel already. */
  questionClosed: "question_closed",
  /**
   * The replies do not fit the question: a wrong count, an unknown label,
   * or more than one label for a question with a single choice.
   */
  answerInvalid: "answer_invalid",
  // Runner issue 09: the limits of a message.
  /** An attachment of the draft names no file that the runner holds. */
  attachmentUnknown: "attachment_unknown",
  /** The draft holds more than 100 attachments, or more than 80 MiB. */
  attachmentsTooLarge: "attachments_too_large",
  /**
   * An attachment of the draft has a name that the upload refuses: the same
   * code and rule as `POST /v1/attachments` (runner spec 5.9).
   */
  nameInvalid: "name_invalid",
  // The repository list and the trust mark (runner spec 5.11).
  /**
   * The folder of the thread has no trust mark, and no folder above it has
   * one: on `thread.create`, and on each command that starts a turn. Only
   * the Mac sets a mark (runner rule 9).
   */
  folderUntrusted: "folder_untrusted",
  /**
   * A trust mark covers the folder of the thread, but the folder fails the
   * trust check, such as a folder that another user can write. The message
   * names the cause. Or no mark covers it, and none can, as it can hold keys.
   * A new mark would not help, so the Mac shows the text and asks for no trust
   * (runner issue 43).
   */
  folderCheckFailed: "folder_check_failed",
  /** The folder of the thread is not a folder on the Mac. */
  folderMissing: "folder_missing",
  /**
   * The agent of another thread can write the git folder of the repository
   * of the folder: it is below the folder of that thread, outside the
   * `.git` at its top, which is all that a sandbox guards. On
   * `thread.create`, and on each command that starts a turn (runner issue
   * 29).
   */
  gitFolderExposed: "git_folder_exposed",
  /**
   * A setting of the repository of the folder runs a shell command that has
   * no approval of the owner: a command of its git config that is not one of
   * the known tool shapes. Only the Mac approves one. On `thread.create`, and
   * on each command that starts a turn.
   */
  gitCommandUnapproved: "git_command_unapproved",
  // The worktree place (runner spec 5.12).
  /**
   * `thread.create` with `worktree` names a folder that is not in a git
   * repository, or a place with no folder.
   */
  notARepository: "not_a_repository",
  /**
   * `thread.create` with `worktree` names a branch or a base that the
   * runner cannot use. A step that fails after the create ends the first
   * turn with a `result` of this subtype instead (`WORKTREE_FAILED`). An
   * archive whose snapshot fails, and an unarchive that cannot make the
   * folder again, get it too (runner issue 14): the thread stays as it was.
   */
  worktreeFailed: "worktree_failed",
  /**
   * The thread would start in another place than `expects` of its
   * `thread.create` says. The refusal has the `branch` of the folder now.
   */
  placeMoved: "place_moved",
  /**
   * `message.send` or `turn.retry` in a thread whose worktree folder is
   * gone: an archive removed it, or the owner did (runner spec 5.12). A
   * `thread.update` with `archived: false` makes it again.
   */
  worktreeGone: "worktree_gone",
  // Protocol issue 08: the size limit of an entry.
  /**
   * The `user.message` of the draft would be over the size limit of an
   * entry (spec 5.15). The runner never cuts the words of the owner.
   */
  messageTooLarge: "message_too_large",
  /**
   * The messages that wait in the thread are at the size cap of the queue
   * (thread protocol issue 19). The runner never drops or cuts one.
   */
  queueFull: "queue_full",
  // More drivers issue 11: the ACP agents of the runner.
  /** The runner holds no ACP agent with this id. */
  agentUnknown: "agent_unknown",
  // "Branch from here" (edit and branch spec 5).
  /**
   * `thread.branch` names a message that no thread can start from: it has no
   * `branchable`, or the agent has no session of that point any more. The
   * message says which.
   */
  branchUnavailable: "branch_unavailable",
  /** The agent could not copy its session. The command can come again. */
  branchFailed: "branch_failed",
  // The owner's git buttons (owner git spec 5.7).
  /**
   * A turn runs or waits for an answer: on `turn.retry`, and on each git
   * command of the owner.
   */
  turnRunning: "turn_running",
  /** The `head` of a git command is not the `HEAD` of the place now. */
  headMoved: "head_moved",
  /**
   * A ticked path has a git filter whose driver runs a `clean` or `process`
   * command. An owner commit runs no program of the repository.
   */
  cleanFilter: "clean_filter",
  /**
   * A git step of the owner failed: no `user.name` or `user.email`, or git
   * gave an error. The message says what failed.
   */
  gitFailed: "git_failed",
} as const

/**
 * The `result` subtype of a first turn whose worktree the runner could not
 * make (runner spec 5.12). `turn.retry` tries the steps again.
 */
export const WORKTREE_FAILED = REFUSAL.worktreeFailed

/**
 * What the runner says about a command. `seq` is the last entry that the
 * command wrote, when it wrote one.
 */
export const receiptSchema = z.discriminatedUnion("state", [
  z.looseObject({
    command: z.uuid(),
    state: z.literal("accepted"),
    seq: z.number().int().positive().optional(),
  }),
  z.looseObject({
    command: z.uuid(),
    state: z.literal("refused"),
    reason: refusalSchema,
  }),
])
export type Receipt = z.infer<typeof receiptSchema>

/**
 * A command that a thread took, with its receipt. The runner keeps one for
 * each command id, for the life of the thread.
 */
export type KeptCommand = { command: Command; receipt: Receipt }

/**
 * The rule of one effect (rule 6).
 * - new: the thread does not know the id. Run the command.
 * - again: the same command came again, as after a drop. Give back the first
 *   receipt, and do nothing.
 * - reused: the same id came with another body. Refuse it with this
 *   receipt, and keep the first one.
 */
export type Repeat =
  | { kind: "new" }
  | { kind: "again"; receipt: Receipt }
  | { kind: "reused"; receipt: Receipt }

export function checkRepeat(
  kept: ReadonlyMap<string, KeptCommand>,
  command: Command,
): Repeat {
  const first = kept.get(command.id)
  if (!first) return { kind: "new" }
  if (canonical(first.command) === canonical(command)) {
    return { kind: "again", receipt: first.receipt }
  }
  return {
    kind: "reused",
    receipt: refuse(command, {
      code: REFUSAL.idReused,
      message: "This command id was sent before with another body.",
    }),
  }
}

/** What a thread knows now, for the commands that name a state. */
export type ThreadView = {
  /** The id of the turn that runs now, or null when no turn runs. */
  turn: string | null
  /** Each approval of the thread, and whether it has an answer. */
  /** "closed": its turn ended or was cancelled, so no agent reads an answer. */
  approvals: ReadonlyMap<string, "open" | "answered" | "closed">
  /**
   * The option ids of each approval that offers a list (spec 5.2). A view
   * with no entry for an approval offers no option for it, and refuses
   * each `{ option }` answer to it.
   */
  approvalOptions?: ReadonlyMap<string, readonly string[]>
  /**
   * Each question of the thread. A runner with no question support leaves
   * it out, and refuses each `question.answer` as unknown.
   */
  questions?: ReadonlyMap<string, QuestionView>
}

/**
 * The refusal of a command that names a state the thread has left, or null
 * when the state lets the command run. So an old command from the outbox of a
 * device cannot hit a new state.
 */
export function refuseForState(
  view: ThreadView,
  command: Command,
): Receipt | null {
  if (command.type === "approval.answer") {
    const state = view.approvals.get(command.approval)
    if (state === undefined) {
      return refuse(command, {
        code: REFUSAL.approvalUnknown,
        message: "The thread has no such approval.",
      })
    }
    if (state === "answered") {
      return refuse(command, {
        code: REFUSAL.approvalAnswered,
        message: "The approval has an answer already.",
      })
    }
    if (state === "closed") {
      return refuse(command, {
        code: REFUSAL.turnEnded,
        message: "The turn of the approval has ended.",
      })
    }
    const { answer } = command
    if (
      typeof answer === "object" &&
      view.approvalOptions?.get(command.approval)?.includes(answer.option) !==
        true
    ) {
      return refuse(command, {
        code: REFUSAL.answerInvalid,
        message: "The approval offers no such option.",
      })
    }
  }
  if (command.type === "question.answer") {
    const question = view.questions?.get(command.question)
    if (question === undefined) {
      return refuse(command, {
        code: REFUSAL.questionUnknown,
        message: "The thread has no such question.",
      })
    }
    if (question.state !== "open") {
      return refuse(command, {
        code: REFUSAL.questionClosed,
        message: "The question has an answer already, or its turn ended.",
      })
    }
    if (command.answer !== "skip") {
      const wrong = checkReplies(question.questions, command.answer.answers)
      if (wrong !== null) {
        return refuse(command, { code: REFUSAL.answerInvalid, message: wrong })
      }
    }
  }
  if (command.type === "turn.cancel" && command.turn !== view.turn) {
    return refuse(command, {
      code: REFUSAL.turnEnded,
      message: "The turn has ended or never ran.",
    })
  }
  return null
}

/**
 * What the runner does with a command: the rule of one effect first, then
 * the state. So a retry of a command that the thread took gets its first
 * receipt, even when the state has moved on since (rule 6). Null means run
 * the command.
 */
export function decide(
  kept: ReadonlyMap<string, KeptCommand>,
  view: ThreadView,
  command: Command,
): Repeat | { kind: "refused"; receipt: Receipt } | null {
  const repeat = checkRepeat(kept, command)
  if (repeat.kind !== "new") return repeat
  const refused = refuseForState(view, command)
  return refused ? { kind: "refused", receipt: refused } : null
}

const commandTypes: ReadonlySet<string> = new Set(
  commandSchema.options.map((option) => option.shape.type.value),
)

/**
 * The refusal of a command that only the runner makes, when a device or an
 * app sends it: the line of a reminder names an automation, and the owner
 * cannot take it back. Null for each other command.
 */
export function refuseServiceCommand(
  command: Command,
): { code: string; message: string } | null {
  return command.type === "reminder.post"
    ? {
        code: "service_command",
        message: "Only the runner sends the line of a reminder.",
      }
    : null
}

const headSchema = z.looseObject({ ...base, type: z.string() })

/**
 * The refused receipt of a body with a valid id, thread and type, when this
 * runner does not know the type. A newer app can send a command that an
 * older runner does not know (rule 7), and it gets a receipt, not a throw.
 * Null for any other body: parse it with `commandSchema`.
 */
export function refuseUnknownCommand(body: unknown): Receipt | null {
  const head = headSchema.safeParse(body)
  if (!head.success || commandTypes.has(head.data.type)) return null
  return {
    command: head.data.id,
    state: "refused",
    reason: {
      code: REFUSAL.commandUnknown,
      message: `This runner does not know the command ${head.data.type}.`,
    },
  }
}

/**
 * How a message goes in. `steer` and `interrupt` need a turn that runs.
 * With no turn, the message starts one, as `auto` does.
 */
export function sendHow(how: SendHow, turnRuns: boolean): SendHow {
  return turnRuns ? how : "auto"
}

function refuse(command: Command, reason: Refusal): Receipt {
  return { command: command.id, state: "refused", reason }
}

// JSON with the keys of each object in order, so two bodies that differ
// only in the order of their keys are the same command.
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v).toSorted(([a], [b]) => (a < b ? -1 : 1)),
        )
      : v,
  )
}

// More drivers issue 11: the commands of the runner itself (spec 5.10). They
// name no thread, so they go to `POST /v1/commands`, not to the path of a
// thread. The runner keeps a receipt for each id, as for the commands of a
// thread, so a retry has one effect (rule 6).

/** The name of an environment variable, as a shell takes it. */
const envNameSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "A variable name holds A-Z, 0-9 and _.")

/** The most variables and arguments that one agent takes. */
export const MAX_AGENT_ENV = 64
export const MAX_AGENT_ARGS = 64

/**
 * Adds an ACP agent: the command that the owner names (spec 7.2). The id of
 * the command becomes the id of the agent, which its threads name as their
 * provider. The environment is stored as plain text on the runner, and no
 * answer of the runner gives it back.
 */
export const acpAgentAddSchema = z.looseObject({
  id: z.uuid(),
  type: z.literal("acp_agent.add"),
  /** The name that the owner reads, as "Gemini CLI". */
  name: z.string().trim().min(1).max(80),
  /** The program: a name that the PATH finds, or a full path. */
  command: z.string().trim().min(1).max(4096),
  args: z.array(z.string().max(4096)).max(MAX_AGENT_ARGS).optional(),
  env: z
    .record(envNameSchema, z.string().max(16_384))
    .refine((env) => Object.keys(env).length <= MAX_AGENT_ENV, {
      message: `An agent takes at most ${MAX_AGENT_ENV} variables.`,
    })
    .optional(),
})

/** Removes an ACP agent. Its threads keep their logs. */
export const acpAgentRemoveSchema = z.looseObject({
  id: z.uuid(),
  type: z.literal("acp_agent.remove"),
  /** The id of the agent: the id of its add command. */
  agent: z.uuid(),
})

export const runnerCommandSchema = z.discriminatedUnion("type", [
  acpAgentAddSchema,
  acpAgentRemoveSchema,
])

export type RunnerCommand = z.infer<typeof runnerCommandSchema>

const runnerCommandTypes: ReadonlySet<string> = new Set(
  runnerCommandSchema.options.map((option) => option.shape.type.value),
)

const runnerHeadSchema = z.looseObject({ id: z.uuid(), type: z.string() })

/**
 * The refused receipt of a runner command whose type this runner does not
 * know, as `refuseUnknownCommand` gives for a thread. Null for any other
 * body: parse it with `runnerCommandSchema`.
 */
export function refuseUnknownRunnerCommand(body: unknown): Receipt | null {
  const head = runnerHeadSchema.safeParse(body)
  if (!head.success || runnerCommandTypes.has(head.data.type)) return null
  return {
    command: head.data.id,
    state: "refused",
    reason: {
      code: REFUSAL.commandUnknown,
      message: `This runner does not know the command ${head.data.type}.`,
    },
  }
}
