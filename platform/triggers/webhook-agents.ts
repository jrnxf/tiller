// The receive steps of the agents in code (spec 5.9, M2 spec 5.2, 5.3). The
// receive path of webhook.ts checks the signature, the delivery id and the
// JSON of a delivery. Then it gives the delivery to the receiver of this file,
// which goes through each agent of the route: schema, `select`, claim, run.

import { getRun, type RunRecord } from "../db/runs"
import { scheduleSpecPropose, watchSpec } from "../db/ticket-watches"
import { isOpenTicket } from "../db/tickets"
import {
  isGroupedInput,
  readIssueLabelEvent,
  type IssueLabelOptions,
} from "../define/triggers"
import { ticketAgentOf, webhookAgents, type Registry } from "../registry"
import { readyLabels } from "../tickets/ready"
import {
  proposeDelayMs,
  receiveSubIssues,
  type SubIssueDeps,
} from "../tickets/sub-issues"
import { detectCiRed, dryRunPrefix } from "./ci-red"
import {
  outcomeLine,
  receiveDelivery,
  shownId,
  startOnce,
  type Delivery,
  type DeliveryProblem,
  type DeliveryResult,
  type ReceiveOutcome,
  type Receiver,
  type SignedDelivery,
} from "./webhook"

import type { Json } from "@jrnxf/tiller/chat/protocol"

import type { Db } from "../db/pool"
import type { RunSubject, WebhookTrigger } from "../define"
import type { Executor } from "../runs/executor"

type AgentOutcome = ReceiveOutcome<RunRecord>

function warn(message: string): void {
  console.warn(message)
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Checks the parsed body against the input schema of the trigger. */
export function checkInput(
  trigger: WebhookTrigger,
  body: unknown,
): DeliveryProblem | null {
  if (trigger.input === undefined) return null
  const parsed = trigger.input.safeParse(body)
  if (parsed.success) return null
  const issue = parsed.error.issues[0]
  const where = issue?.path.length ? ` (${issue.path.join(".")})` : ""
  return {
    kind: "bad_input",
    message: `The body does not fit the input of this agent${where}: ${issue?.message ?? "check the fields"}.`,
  }
}

/**
 * The last of the receive steps: starts the run of a signed, checked
 * delivery, once for each delivery id.
 */
export function deliver(deps: {
  db: Db
  executor: Pick<Executor, "submit">
  agentId: string
  deliveryId: string
  event?: string | null
  input: Json
  groupKey?: string
  /** The issue that the pull request of the run closes (M4 6.13). */
  issue?: number
  /** The repository of the run, from the issue of the event (M4 6.15). */
  repository?: string
  /** What the run is about, from the select of the agent. */
  subject?: RunSubject
  log?: (message: string) => void
}): Promise<DeliveryResult<RunRecord>> {
  const { db, executor, agentId, deliveryId } = deps
  return startOnce({
    db,
    name: agentId,
    deliveryId,
    find: (id) => getRun(db, id),
    start: () =>
      executor.submit({
        agentId,
        trigger: {
          kind: "webhook",
          detail: { deliveryId, event: deps.event ?? null },
        },
        input: deps.input,
        groupKey: deps.groupKey,
        ...(deps.issue === undefined ? {} : { issue: deps.issue }),
        ...(deps.repository === undefined
          ? {}
          : { repository: deps.repository }),
        ...(deps.subject === undefined ? {} : { subject: deps.subject }),
      }),
    log: deps.log,
  })
}

export type AgentReceiveDeps = {
  registry: Pick<Registry, "agents">
  db: Db
  executor: Pick<Executor, "submit">
  /** `GITHUB_OWNER_LOGIN`, for the `select` of a trigger that needs it. */
  ownerLogin?: string
  /**
   * The ticket loop: a sub_issues event or the label of a spec schedules its
   * propose (ticket loop spec 5.1.1). With none, the dispatcher is off.
   */
  tickets?: Pick<SubIssueDeps, "canceller" | "delayMs">
  log?: (message: string) => void
}

// The outcome of one delivery that went to many agents. A run that started
// wins over a repeat, and a busy agent wins over both, so the sender tries
// again and the agents that took it see a repeat then. Only when every agent
// rejects it does the sender see a rejection.
const outcomeRank: Record<AgentOutcome["kind"], number> = {
  busy: 4,
  started: 3,
  repeat: 2,
  ignored: 1,
  rejected: 0,
}

function combine(outcomes: readonly AgentOutcome[]): AgentOutcome {
  let best = outcomes[0]
  for (const outcome of outcomes) {
    if (
      best === undefined ||
      outcomeRank[outcome.kind] > outcomeRank[best.kind]
    ) {
      best = outcome
    }
  }
  if (best === undefined) throw new Error("A delivery reached no agent.")
  return best
}

/** A delivery to the agents in code, through all of the receive steps. */
export function receiveForAgents(
  deps: AgentReceiveDeps & {
    webhookSecrets: Readonly<Record<string, string>>
  },
  delivery: Delivery,
): Promise<AgentOutcome> {
  return receiveDelivery(
    {
      webhookSecrets: deps.webhookSecrets,
      receiverOf: (name) => agentReceiver(deps, name),
      log: deps.log,
    },
    delivery,
  )
}

/** The receiver of the agents of one route. Undefined when it has none. */
function agentReceiver(
  deps: AgentReceiveDeps,
  name: string,
): Receiver<RunRecord> | undefined {
  const targets = webhookAgents(deps.registry, name)
  // The agents of one source share the headers, as the registry checks.
  const first = targets[0]?.trigger
  if (first === undefined) return undefined
  return {
    signatureHeader: first.signatureHeader,
    deliveryIdHeader: first.deliveryIdHeader,
    eventHeader: first.eventHeader,
    receive: (delivery) => receiveAll(deps, targets, first.source, delivery),
  }
}

/**
 * The steps of each agent of one route. Each agent gets one log line with its
 * outcome, or with `error` when its steps throw.
 */
async function receiveAll(
  deps: AgentReceiveDeps,
  targets: ReturnType<typeof webhookAgents>,
  source: string | undefined,
  delivery: SignedDelivery,
): Promise<AgentOutcome> {
  const log = deps.log ?? warn
  const { deliveryId, event, body } = delivery
  const line = (agentId: string, outcome: AgentOutcome["kind"] | "error") =>
    log(outcomeLine(agentId, deliveryId, outcome))
  const outcomes: AgentOutcome[] = []
  // One agent that throws, such as one with a missing env variable, does not
  // keep the delivery from the others. The first error is thrown at the end,
  // so the sender tries again, and the agents that took it see a repeat.
  let failure: { error: unknown } | null = null
  // The ticket loop reads the sub-issue changes of the GitHub App. No agent
  // trigger owns them, so this step runs once for the source.
  if (
    event === "sub_issues" &&
    source === "github" &&
    deps.tickets !== undefined
  ) {
    try {
      const result = await receiveSubIssues(
        { ...deps.tickets, db: deps.db, registry: deps.registry, log },
        body,
      )
      log(
        result.kind === "scheduled"
          ? `Delivery: tickets, id ${shownId(deliveryId)}, propose of ${result.repository}#${result.specIssue} scheduled.`
          : `Delivery: tickets, id ${shownId(deliveryId)}, outcome ignored.`,
      )
    } catch (error) {
      log(`Delivery: tickets, id ${shownId(deliveryId)}, outcome error.`)
      failure ??= { error }
    }
  }
  // The dry run of the CI fix run: a red suite on the head of a chat pull
  // request writes one line. It starts nothing, so its fault only logs.
  if (event === "check_suite" && source === "github") {
    try {
      await detectCiRed({ db: deps.db, log }, shownId(deliveryId), body)
    } catch (error) {
      log(
        `${dryRunPrefix} the delivery ${shownId(deliveryId)} could not be matched: ${errorText(error)}`,
      )
    }
  }
  for (const { agent, trigger } of targets) {
    try {
      const outcome = await agentSteps(deps, {
        agentId: agent.id,
        trigger,
        ...delivery,
      })
      line(agent.id, outcome.kind)
      outcomes.push(outcome)
    } catch (error) {
      line(agent.id, "error")
      failure ??= { error }
    }
  }
  if (failure !== null) throw failure.error
  return combine(outcomes)
}

/** The steps of one agent, after the checks that all agents of a route share. */
async function agentSteps(
  deps: AgentReceiveDeps,
  delivery: SignedDelivery & { agentId: string; trigger: WebhookTrigger },
): Promise<AgentOutcome> {
  const { agentId, trigger, deliveryId, event, body, receivedAt } = delivery
  const log = deps.log ?? warn
  const problem = checkInput(trigger, body)
  if (problem !== null) {
    const { kind: reason, message } = problem
    return { kind: "rejected", reason, message }
  }

  // Without `select`, stored as sent. The schema checked the body and did not
  // change it.
  let input = body as Json
  let groupKey: string | undefined
  let issue: number | undefined
  let repository: string | undefined
  let subject: RunSubject | undefined
  // The label of a spec starts no run here: it schedules the propose of the
  // spec (spec 5.1.1, 5.2.1). `select` below then ignores the event.
  if (trigger.issueLabel !== undefined) {
    await proposeLabeledSpec(deps, trigger.issueLabel, {
      event,
      body,
      receivedAt,
    })
  }

  // Before the claim, so an event of no interest writes nothing.
  if (trigger.select !== undefined) {
    try {
      const selected = trigger.select({
        event,
        body,
        receivedAt,
        ownerLogin: deps.ownerLogin ?? null,
      })
      if (isGroupedInput(selected)) {
        input = selected.input
        groupKey = selected.groupKey
        subject = selected.subject
        // Only the issue label trigger may name the issue that the pull
        // request closes, and the repository of the run (M4 6.15). A custom
        // select cannot close an issue or pick a repository.
        if (trigger.issueLabel !== undefined) {
          issue = selected.issue
          repository = selected.repository
        }
      } else {
        input = selected
      }
    } catch (error) {
      // The message of the error can quote the body, so the line takes the
      // name only.
      const name =
        error instanceof Error ? error.name : "a value that is not an Error"
      log(
        `The select of the agent ${agentId} failed on the delivery ${deliveryId}: ${name}`,
      )
      return {
        kind: "rejected",
        reason: "select_failed",
        message: "The agent could not read this event.",
      }
    }
    if (input === null) return { kind: "ignored" }
  }

  // A ticket of an open list belongs to the ticket loop, whatever the shape
  // of the issue, so its label starts no second run (ticket loop spec 5.2.1).
  if (
    issue !== undefined &&
    repository !== undefined &&
    (await isOpenTicket(deps.db, repository, issue))
  ) {
    log(
      `The label on ${repository}#${issue} starts no run of the agent ${agentId}: the issue is a ticket of an open ticket list, so the ticket loop runs it.`,
    )
    return { kind: "ignored" }
  }

  return deliver({
    db: deps.db,
    executor: deps.executor,
    agentId,
    deliveryId,
    event,
    input,
    groupKey,
    issue,
    repository,
    subject,
    log,
  })
}

/**
 * True when the label is a ready label of the tickets trigger of the
 * repository (ticket loop spec 5.2.1). Then one label names a lone issue, a
 * spec and a ticket, and the shape at the time of the label can change.
 */
export function sharesTicketLabel(
  registry: Pick<Registry, "agents">,
  repository: string,
  label: string,
): boolean {
  const found = ticketAgentOf(registry, repository)
  return (
    found !== undefined &&
    readyLabels(found.label).includes(label.toLowerCase())
  )
}

/**
 * The owner's label on an open spec, when the label is also the ready label
 * of the ticket agent of the repository: the propose of the spec comes after
 * the debounce. A lone issue starts its run at once through `select`, and a
 * later sub-issue cancels that run (platform/tickets/sub-issues.ts).
 */
async function proposeLabeledSpec(
  deps: AgentReceiveDeps,
  options: Readonly<IssueLabelOptions>,
  delivery: { event: string | null; body: unknown; receivedAt: Date },
): Promise<void> {
  if (deps.tickets === undefined) return
  let read: ReturnType<typeof readIssueLabelEvent>
  try {
    read = readIssueLabelEvent(options, {
      ...delivery,
      ownerLogin: deps.ownerLogin ?? null,
    })
  } catch {
    // `select` reads the same event and answers for it.
    return
  }
  if (read === null || read.shape !== "spec") return
  const { repository, issue } = read.input
  if (!sharesTicketLabel(deps.registry, repository, options.label)) return
  const key = repository.toLowerCase()
  await watchSpec(deps.db, key, issue)
  await scheduleSpecPropose(
    deps.db,
    { repository: key, specIssue: issue },
    deps.tickets.delayMs ?? proposeDelayMs,
  )
}
