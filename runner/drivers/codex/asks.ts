// The map of the Codex approvals and questions to the cards of the owner
// (more drivers spec, section 5.5). The shapes come from
// `codex app-server generate-ts`, Codex CLI 0.167.1. Each answer that the
// owner did not give is a decline or a cancel, never an accept.
import { formatDuration } from "@jrnxf/tiller/chat/client/duration"
import { questionItemsSchema } from "@jrnxf/tiller/chat/protocol"
import { z } from "zod"

import { grantLabel, wholeName } from "../grant"
import {
  flat,
  join,
  line,
  lines,
  partsOf,
  short,
  shown as shownTexts,
  textOf,
  type ShownTexts,
} from "../shown"
import { innerCommand } from "./map"
import { followed, permissionFields, WRITES } from "./permissions"

import type {
  ApprovalOption,
  JsonObject,
  QuestionItem,
  QuestionReply,
  TextPart,
} from "@jrnxf/tiller/chat/protocol"

import type {
  ApprovalAsk,
  ApprovalReply,
  QuestionAnswer,
} from "../../queue/types"

/** The answers of a command or a file change approval. */
export type Decision = "accept" | "acceptForSession" | "decline" | "cancel"

/**
 * The answers of an approval (spec section 2.5). The id is the answer.
 * The session answer names what it grants, as Codex CLI 0.167.1 does, and
 * a card with no session grant leaves it out.
 */
export function approvalOptions(session: string | null): ApprovalOption[] {
  return [
    { id: "accept", label: "Allow", kind: "allow_once" },
    ...(session === null
      ? []
      : [
          {
            id: "acceptForSession",
            label: session,
            kind: "allow_always" as const,
          },
        ]),
    { id: "decline", label: "Deny", kind: "reject_once" },
    { id: "cancel", label: "Deny and stop", kind: "reject_once" },
  ]
}

/** How long the driver keeps the Codex process after the last turn. */
export const defaultIdleMs = 120_000
const IDLE = formatDuration(defaultIdleMs / 1000)

/**
 * When "Always allow" of a command ends. The driver keeps the grant for one
 * Codex process, and ends that process some time after the last turn. A new
 * session, a turn with other tools and a stop that hangs end it before that.
 * An allowed write outside the folder and more write access do too: see `Writes`.
 */
const ENDS = `ends ${IDLE} after the last turn of this thread, or sooner if Codex or the runner restarts, you allow a write outside this folder, or you give more write access.`
export const GRANT_ENDS = `Always allow ${ENDS}`
/** The same for a tool of an MCP server, with what the button allows. */
export const TOOL_GRANT_ENDS = `Always allow covers this tool with any input. It ${ENDS}`

// The same end for the other cards. The line is a fact of the card, not a
// line of the effect: the effect box scrolls, and a long command would hide
// the line below its fold.
export const SESSION_LINE = `A session grant lasts until the Codex process ends (${IDLE} after the last turn, or a runner restart), across turns, or until you give more write access.`

/** The line for a lasting answer that came after such a write. */
export const NOT_KEPT_LINE =
  "The runner allowed this once and keeps no lasting answer, as you allowed a write outside this folder or gave more write access."

/**
 * What an allow lets the agent write. `access` is access to a place, which ends
 * each lasting answer: the agent can change there what a granted command runs.
 * Else it is the files of one change. Those outside the folder of the thread
 * end the lasting answers of commands, as one can be a hook or a config of git,
 * and those of tools, as one can be a file that the server reads.
 */
export type Writes = "access" | { files: string[] }

const decisions: Partial<Record<string, Decision>> = {
  accept: "accept",
  acceptForSession: "acceptForSession",
  decline: "decline",
  cancel: "cancel",
}

/**
 * The Codex answer of the owner's reply. An option that the card did not
 * offer, or that is unknown, declines.
 */
export function decisionOf(
  reply: ApprovalReply,
  offered: readonly ApprovalOption[],
): Decision {
  if (reply.answer === "approve") return "accept"
  if (reply.answer === "deny") return "decline"
  const { option } = reply.answer
  if (!offered.some((one) => one.id === option)) return "decline"
  return decisions[option] ?? "decline"
}

/** The line for a note that cannot reach Codex with the answer. */
export const NO_NOTE_LINE = "Codex takes no note with an answer."

/** The steer that carries the owner's note after the answer. */
export function noteSteer(note: string) {
  return `My note on that approval: ${note}`
}

/** Codex sends the forms of an MCP server, and asks for its tools, as this. */
export const ELICITATION = "mcpServer/elicitation/request"

/** Codex asks for permissions beyond its sandbox with this. */
export const PERMISSIONS = "item/permissions/requestApproval"

// The lines that the thread shows when the runner answers by itself.
export const SECRET_LINE =
  "Codex asked for a secret. Type it in Codex CLI, not here."
export const declineLines: Partial<Record<string, string>> = {
  [PERMISSIONS]:
    "Codex asked for more permissions. The runner declined: it could not show the whole request.",
  [ELICITATION]:
    "An MCP server asked for input through Codex. The runner declined: it cannot ask for it yet.",
  execCommandApproval:
    "Codex asked for an approval in its old form. The runner declined it.",
  applyPatchApproval:
    "Codex asked for an approval in its old form. The runner declined it.",
}
export const UNFIT_QUESTION_LINE =
  "Codex asked a question that this app cannot show, so the runner gave it no answer."

/** The decline of each request that the owner never sees. */
export const declines: Partial<Record<string, unknown>> = {
  // Grants nothing, for this turn only.
  [PERMISSIONS]: { permissions: {}, scope: "turn" },
  [ELICITATION]: { action: "decline", content: null, _meta: null },
  // The v1 answer (`ReviewDecision`): deny, and the turn goes on.
  execCommandApproval: {
    decision: { denied: { rejection: "The runner declined it." } },
  },
  applyPatchApproval: {
    decision: { denied: { rejection: "The runner declined it." } },
  },
}

const onTurn = { turnId: z.string(), itemId: z.string() }
const commandApproval = z.looseObject({
  ...onTurn,
  // Older servers send no kind: it is then a command.
  kind: z.string().nullish(),
  reason: z.string().nullish(),
  command: z.string().nullish(),
  cwd: z.string().nullish(),
  networkApprovalContext: z
    .looseObject({ host: z.string(), protocol: z.string() })
    .nullish(),
  additionalPermissions: z.unknown().optional(),
  environmentId: z.string().nullish(),
  // Not in the 0.167.1 types of this request, but in the auto review of a
  // stdin write: read it if it comes.
  stdin: z.string().nullish(),
})
const fileApproval = z.looseObject({
  ...onTurn,
  reason: z.string().nullish(),
  grantRoot: z.string().nullish(),
})
const userInput = z.looseObject({
  ...onTurn,
  questions: z.array(
    z.looseObject({
      id: z.string(),
      header: z.string(),
      question: z.string(),
      // Not a strict boolean: a question that does not say false is secret.
      isSecret: z.unknown(),
      options: z
        .array(z.looseObject({ label: z.string(), description: z.string() }))
        .nullish(),
    }),
  ),
})

/** The place of an item in the thread: its step, if the map has one. */
export type ItemLookup = (itemId: string) => {
  step: number | null
  item: unknown
}

const fileChanges = z.looseObject({
  changes: z.array(
    z.looseObject({
      path: z.string(),
      kind: z.looseObject({
        type: z.string(),
        move_path: z.string().nullish(),
      }),
    }),
  ),
})

/** The command that takes the input of a `writeStdin` approval. */
const runningCommand = z.looseObject({ command: z.string() })

/** The texts of a Codex card, in pieces. */
type CodexTexts = Omit<ShownTexts, "options"> & {
  /** The label of the session answer, or null when the card has none. */
  session: TextPart[] | null
}

/** The texts of a Codex card for the event, with its answers. */
function shown({ session, ...texts }: CodexTexts) {
  const options = approvalOptions(session === null ? null : textOf(session))
  const labels = options.map((option) =>
    option.kind === "allow_always" && session !== null
      ? session
      : [option.label],
  )
  return { ...shownTexts({ ...texts, options: labels }), options }
}

/** The kinds of a command approval that the card shows. */
const commandKinds = new Set(["command", "humanCommand"])

/** The line for a command that asks for permissions that no card can show. */
const UNSHOWN_PERMISSIONS =
  "Codex asked to run a command with more permissions. The runner declined: it could not show all of them."

/** The line for a command approval of a kind that the card cannot show. */
export function unknownKindLine(kind: string) {
  return `Codex asked to approve an action of the kind "${textOf(short(kind))}", which this app cannot show. The runner declined it.`
}

/** The sub-agent that asks, with the name that Codex gives it, if any. */
export type AskingAgent = { name: string | null }

/**
 * Who asks, as the start of the sentence of a card. A sentence has no marks
 * around a value, as the list and an alert show it as plain text. So it ends
 * with the value and no full stop: `rm -rf .` must not read as another command.
 */
export function asker(agent: AskingAgent | null): TextPart[] {
  if (agent === null) return ["Codex"]
  return agent.name === null
    ? ["A Codex sub-agent"]
    : join("Codex sub-agent ", short(agent.name))
}

/**
 * The line for an approval of a sub-agent that gets no card. `hide` takes
 * the secrets out of a value before the cut, as half of one is no match.
 * `wanted` says what it asked for when that is no command.
 */
export function agentLine(
  params: unknown,
  hide: (text: string) => string,
  wanted = "asked for an approval",
): string {
  const command = askedCommand(params)
  const wish =
    command === null
      ? hide(wanted)
      : `asked to run \`${textOf(short(hide(command)))}\``
  return `A Codex sub-agent ${wish}. The runner declined it: it could not show a card for it.`
}

/** The pieces of a text with lines, or null when the card would cut it. */
function wholeLine(text: string): TextPart[] | null {
  const parts = line(text)
  return textOf(parts) === textOf(partsOf(text, true)) ? parts : null
}

/** The facts of a card: Codex's reason, apart from the title. */
export function whyField(reason: string | null | undefined) {
  const text = reason?.trim()
  return text ? [{ label: "Why", value: line(text) }] : []
}

/** The facts of a card, with the end of its session grant when it has one. */
function sessionFields(
  reason: string | null | undefined,
  session: TextPart[] | null,
) {
  return session === null
    ? whyField(reason)
    : [...whyField(reason), { label: "Session", value: [SESSION_LINE] }]
}

/**
 * The session answer that names one value, or null when the label cannot
 * show the whole value as it is.
 */
function namesWhole(before: string, value: string, after: string) {
  const label = join(before, short(value), after)
  return textOf(label) === `${before}${value}${after}` ? label : null
}

/**
 * The session answer of a command. Codex then runs this command in this
 * folder, and asks for each other one (measured on Codex CLI 0.172.0). A card
 * of a compound command, or of one that asks for more permissions, has none.
 */
function commandSession(command: string | null, more: unknown) {
  const name = command === null || more ? null : wholeName(command)
  return name === null ? null : [grantLabel(name)]
}

/** The protocols of a network approval, by their names in its item id. */
const protocols: Partial<Record<string, string>> = {
  http: "http",
  https: "https",
  "socks5-tcp": "socks5Tcp",
  "socks5-udp": "socks5Udp",
}

/**
 * The port and the key of a network approval. The request names the port only
 * in its item id, `network#local#http#example.com#80#<id>` (measured on Codex
 * CLI 0.172.0). Codex asks again for each other environment, protocol and
 * port. Null when the id does not fit the rest of the request.
 */
function networkPlace(
  itemId: string,
  environmentId: string | null,
  context: { host: string; protocol: string },
) {
  const found = /^network#([^#]+)#([^#]+)#([^#]+)#(\d{1,5})#[^#]+$/.exec(itemId)
  const [, environment, name = "", host, port] = found ?? []
  const same =
    host === context.host &&
    protocols[name] === context.protocol &&
    (environmentId === null || environment === environmentId)
  if (!same || port === undefined) return null
  return {
    port,
    key: `host:${JSON.stringify([environment, name, host, port])}`,
  }
}

/** The command that a command approval asks for, or null. */
export function askedCommand(params: unknown): string | null {
  const one = commandApproval.safeParse(params)
  return one.success && typeof one.data.command === "string"
    ? innerCommand(one.data.command)
    : null
}

/** A request that the card shows, or one that the runner declines. */
export type Asked =
  | {
      turnId: string
      ask: ApprovalAsk
      writes: Writes | null
      /**
       * What the lasting answer of the card allows. A later request whose keys
       * are all kept needs no card. Empty when the card has no such answer.
       */
      keys: string[]
    }
  | { turnId: string; declined: string }

/** The keys of the lasting answers of commands. */
export const COMMAND_KEY = "command:"

/** The keys of the lasting answers of tools of MCP servers. */
export const TOOL_KEY = "tool:"

/**
 * The card of a command approval or a file change approval, with the
 * Codex turn that asks. The title says what Codex wants, and Codex's
 * reason is the "Why" field. Each value from the model shows its control
 * characters. A kind that the card cannot show is declined with a line.
 * Null when the request does not fit its shape. `own` is the folder of the
 * thread when a lasting grant of this command holds there (`holdsGrant`), else null. A
 * command gets the lasting answer only in that folder, by the same text: a link
 * or a folder that the agent moves would take it to another repository.
 *
 * `agent` is the sub-agent that asks, or null for the main agent. Its card has
 * no session answer: an answer for one sub-agent would say nothing about the
 * others, and none about the main agent. `lasts` is false when no card can have
 * one (`Proc.grants`).
 */
export function approvalAsk(
  method: string,
  params: unknown,
  lookup: ItemLookup,
  own: string | null,
  agent: AskingAgent | null = null,
  lasts = agent === null,
): Asked | null {
  const who = asker(agent)
  if (method === "item/commandExecution/requestApproval") {
    const one = commandApproval.safeParse(params)
    if (!one.success) return null
    const { turnId, itemId, reason, cwd, networkApprovalContext } = one.data
    const environmentId = one.data.environmentId ?? null
    const more = one.data.additionalPermissions
    const kind = one.data.kind ?? "command"
    const command =
      typeof one.data.command === "string"
        ? innerCommand(one.data.command)
        : null
    // Codex gives them to the command with an allow, so the card says each one.
    const extra = more ? permissionFields(more) : []
    if (kind === "writeStdin") {
      // The request names the shell only by its item, and sends the input as
      // the command (measured on Codex CLI 0.172.0).
      const found = lookup(itemId)
      const shell = runningCommand.safeParse(found.item)
      const sent = one.data.stdin ?? command
      const lost = (missing: string) => ({
        turnId,
        declined: `Codex asked to send input to a running command. The runner declined: it could not show ${missing}.`,
      })
      const running = shell.success
        ? wholeLine(innerCommand(shell.data.command))
        : null
      const typed = sent === null ? null : wholeLine(sent)
      if (running === null) return lost("which command it is")
      if (sent === null || typed === null) return lost("the input")
      if (extra === null) return lost("all permissions of that command")
      const texts = shown({
        question: join(who, " wants to send input to a running command."),
        effect: cwd ? flat(`In ${cwd}`) : [],
        // Rows of their own, so no line of a value can pass for another one.
        fields: [
          ...extra,
          { label: "Input", value: typed },
          { label: "Command", value: running },
          ...whyField(reason),
        ],
        // Codex names no session grant for input.
        session: null,
      })
      return {
        turnId,
        ask: {
          step: found.step,
          toolName: "Bash",
          toolUseId: itemId,
          input: { stdin: sent, ...(cwd ? { cwd } : {}) },
          reason: null,
          ...texts,
          body: null,
          calls: 1,
        },
        // The input makes the command go on with its permissions.
        writes: extra.some(({ label }) => label === WRITES) ? "access" : null,
        keys: [],
      }
    }
    if (extra === null) return { turnId, declined: UNSHOWN_PERMISSIONS }
    if (!commandKinds.has(kind)) {
      return { turnId, declined: unknownKindLine(kind) }
    }
    const host = networkApprovalContext?.host ?? null
    const place = networkApprovalContext
      ? networkPlace(itemId, environmentId, networkApprovalContext)
      : null
    // The words after the host: "port 80 (http)".
    const by = networkApprovalContext
      ? join(
          place === null ? " " : ` port ${place.port} `,
          "(",
          short(networkApprovalContext.protocol),
          ")",
        )
      : []
    const input: JsonObject = {
      ...(command === null ? {} : { command }),
      ...(cwd ? { cwd } : {}),
      ...(host === null ? {} : { host }),
      ...Object.fromEntries(
        extra.map(({ label, value }) => [label, textOf(value)]),
      ),
    }
    const lasting = !lasts
      ? null
      : host === null
        ? commandSession(command, more)
        : place === null
          ? null
          : namesWhole(
              "Allow network access to `",
              host,
              `\`${textOf(by)} for the rest of the session`,
            )
    const grant =
      host === null && lasting !== null && own !== null && cwd === own
        ? { ends: GRANT_ENDS }
        : null
    const session = host === null && grant === null ? null : lasting
    const texts = shown({
      question:
        command !== null
          ? join(who, " wants to run ", short(command))
          : host !== null
            ? join(who, " wants network access to ", short(host), by)
            : join(who, " wants to run a command."),
      effect: lines([
        // A grant is only for the folder of the thread, so it needs no line.
        cwd && grant === null ? flat(`In ${cwd}`) : null,
        // Above the command: the box scrolls, and a long command hides the end.
        ...extra.map(({ label, value }) => join(`${label}: `, value)),
        command === null ? null : line(`$ ${command}`),
        networkApprovalContext
          ? join("Network access to ", flat(networkApprovalContext.host), by)
          : null,
      ]),
      fields:
        grant === null ? sessionFields(reason, session) : whyField(reason),
      session,
    })
    return {
      turnId,
      ask: {
        step: lookup(itemId).step,
        toolName: "Bash",
        toolUseId: itemId,
        input,
        reason: null,
        ...texts,
        ...(grant === null ? {} : { grant }),
        body: null,
        calls: 1,
      },
      writes: extra.some(({ label }) => label === WRITES) ? "access" : null,
      keys:
        session === null
          ? []
          : place === null
            ? [
                COMMAND_KEY +
                  JSON.stringify([kind, one.data.command, cwd, environmentId]),
              ]
            : [place.key],
    }
  }
  if (method === "item/fileChange/requestApproval") {
    const one = fileApproval.safeParse(params)
    if (!one.success) return null
    const { turnId, itemId, reason, grantRoot } = one.data
    // The approval names the item, and the item holds the files.
    const found = lookup(itemId)
    const parsed = fileChanges.safeParse(found.item)
    const changes = parsed.success
      ? parsed.data.changes.map(({ path, kind }) => ({
          path,
          kind: kind.type,
          ...(kind.move_path ? { to: kind.move_path } : {}),
        }))
      : []
    const only = changes.length === 1 ? changes[0] : undefined
    // With no files on the card, "these files" names nothing.
    // Below, a key is the real path, so a link that moves takes no answer along.
    // Access to a whole place ends each lasting answer, so it is none itself.
    const session =
      !lasts || grantRoot || changes.length === 0
        ? null
        : ["Allow changes to these files for the rest of the session"]
    const written = changes.flatMap(({ path, to }) =>
      to === undefined ? [path] : [path, to],
    )
    const texts = shown({
      question: only
        ? join(who, " wants to change ", short(only.path))
        : changes.length > 1
          ? join(who, ` wants to change ${changes.length} files.`)
          : join(who, " wants to change files."),
      effect: lines([
        ...(changes.length === 0
          ? [["Codex did not name the files."]]
          : changes.map(({ path, kind, to }) =>
              flat(
                `${kind} ${path}${to === undefined ? "" : ` and move it to ${to}`}`,
              ),
            )),
        grantRoot ? flat(`Write access to ${grantRoot}`) : null,
      ]),
      fields: sessionFields(reason, session),
      session,
    })
    return {
      turnId,
      ask: {
        step: found.step,
        toolName: only ? "Edit" : "MultiEdit",
        toolUseId: itemId,
        // The path is where the step line of the call has it (`map.ts`).
        input: {
          ...(only ? { file_path: only.path } : {}),
          changes,
          ...(grantRoot ? { grantRoot } : {}),
        },
        reason: null,
        ...texts,
        body: null,
        calls: 1,
      },
      writes: grantRoot ? "access" : { files: written },
      keys:
        session === null ? [] : written.map((path) => `file:${followed(path)}`),
    }
  }
  return null
}

/** A Codex question request, split into what the owner sees and the rest. */
export type QuestionPlan = {
  turnId: string
  itemId: string
  /** The id of each Codex question, secret or not, in order. */
  ids: string[]
  /** The items of the card, each with its Codex id. Empty when all are secret. */
  shown: (QuestionItem & { id: string })[]
  /** True when a question was secret. */
  secret: boolean
}

// The label that Codex offered for each label that the card shows, by
// card item. The card shows a label escaped and cut, and the owner's pick
// goes back to Codex as the label that Codex offered.
const offeredLabels = new WeakMap<object, ReadonlyMap<string, string>>()

/**
 * The plan of a question request. A question that is secret never goes
 * into `shown` (rule 6). Each text from the model is in its text form and
 * cut, as on an approval card: a question has no pieces for a chip. Null
 * when the request does not fit the card: the driver then answers it with
 * empty lists. Two labels that are the same after the cut do not fit.
 */
export function questionPlan(params: unknown): {
  plan: QuestionPlan | null
  ids: string[]
  turnId: string | null
} {
  const one = userInput.safeParse(params)
  if (!one.success) {
    const turnId = (params as { turnId?: unknown } | undefined)?.turnId
    return {
      plan: null,
      ids: [],
      turnId: typeof turnId === "string" ? turnId : null,
    }
  }
  const { turnId, itemId, questions } = one.data
  const ids = questions.map((question) => question.id)
  const shown = questions
    .filter((question) => question.isSecret === false)
    .map(({ id, header, question, options }) => {
      const choices = (options ?? []).map(({ label, description }) => ({
        offered: label,
        label: textOf(short(label)),
        description: textOf(line(description)),
      }))
      const item = {
        id,
        question: textOf(line(question)),
        header: textOf(short(header)),
        options: choices.map(({ label, description }) => ({
          label,
          description,
        })),
        multiSelect: false,
      }
      offeredLabels.set(
        item,
        new Map(choices.map(({ label, offered }) => [label, offered])),
      )
      return item
    })
  const unique = new Set(ids).size === ids.length
  const fits =
    unique &&
    ids.length > 0 &&
    (shown.length === 0 || questionItemsSchema.safeParse(shown).success)
  if (!fits) return { plan: null, ids, turnId }
  return {
    plan: { turnId, itemId, ids, shown, secret: shown.length < ids.length },
    ids,
    turnId,
  }
}

function valuesOf(
  reply: QuestionReply | undefined,
  offered: ReadonlyMap<string, string> | undefined,
): string[] {
  if (reply === undefined) return []
  if ("labels" in reply) {
    return reply.labels.map((label) => offered?.get(label) ?? label)
  }
  if ("text" in reply) return [reply.text]
  return []
}

/**
 * The Codex answer of the owner's answer. Each reply belongs to the card
 * item at its place, and goes back under that item's Codex id, with each
 * picked label as Codex offered it. A secret question, a skip and a
 * missing reply get an empty list.
 */
export function questionResult(
  ids: readonly string[],
  shown: readonly { id: string }[],
  answer: QuestionAnswer | null,
) {
  const answers: Record<string, { answers: string[] }> = {}
  for (const id of ids) answers[id] = { answers: [] }
  if (answer !== null && answer !== "skip") {
    for (const [index, item] of shown.entries()) {
      answers[item.id] = {
        answers: valuesOf(answer.answers[index], offeredLabels.get(item)),
      }
    }
  }
  return { answers }
}
