// The service that the UI work and the browser tests share. It starts a
// throwaway Postgres, applies the migrations, loads the fixture agents and
// plays recorded runs with the fake runner. No model runs and no real key is
// used.
//
// Some fixture agents play their own recordings, for the controls, the
// steps of the run view and the chat:
// - `ask-agent` asks before it saves a note. An approval plays the recorded
//   run of an approval, and a denial plays the recorded run of a denial. With
//   the input "two" it asks for two calls in one turn. With the input
//   "gated" it starts only when a test opens its gate (gatePath). With the
//   input "paced" it waits before each model message, as a real run does.
// - `budget-agent` has a tiny budget. The first run in a new service asks
//   for its call: the budget counts the cost of a request only after that
//   request. Each later run asks the budget before its call. A deny cancels
//   the run. Only this agent has a budget that the service checks.
// - `failing-tool` runs its tool handler, so its run fails at step 4. A retry
//   from that step plays echo-read with its recorded tool result, so it
//   passes. A retry from the start plays the first run again and fails. With the input "no-result" it plays a run
//   that ends with no valid result.
// - `pr-agent` opens a pull request with its first run. A follow-up of that
//   run plays a plain text answer.
// - `handoff-agent` passes with a result that offers a handoff to pr-agent.
// - `echo` with the input "live-run" plays a coding run with the spend lines
//   of its model proxy (tests/fixtures/sdk/live-run.jsonl). With the input
//   "live-run-held" it holds its second model call until a test opens its
//   gate (gatePath).
// - `echo` with the input "tape" plays the tape of the options, the events
//   of a real run at their recorded times (platform/runtime/tape-runner.ts).
// Every other agent plays the recording of the options.
//
// One approved ticket list of an invented repository waits on a blocker that
// closed with no merge, so the Tickets screen and the Dashboard badge have
// one ticket question to show (seedTicketQuestion).
//
// The repository marks have a fake GitHub read: the seeded repository has a
// public/favicon.svg, and every other repository has no icon file. The
// lookup sweeps every 2s, so a new repository shows its mark soon.
//
// A browser needs a device credential (sign-in spec 5.9). The service pairs
// one device at its first start: `session` holds its secret, and
// GET /dev/sign-in sets it as the cookie of the browser and opens the
// console. The browser tests put it in the storage state of each context.
//
// The pools have credential health with a fake model API. Two routes play a
// refused credential, for the console banner (credential health spec 4.7):
// - POST /api/fake/credentials/:pool/refuse?run=<id> pauses the pool, as a
//   401 of that run does. Each check of the pool gets 401 from then on.
// - POST /api/fake/credentials/:pool/fix makes the next check pass, as a new
//   credential and a deploy do.
//
// With `agents: false` it starts none of the agents in code, as the service
// does with no agents folder: no fixture agent, no recording, no pool and no
// ticket question. The hub, the automations and the sign-in work.
import { cp, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  createPairing,
  createRedeemLimiter,
  redeemPairing,
} from "../platform/access/pairing"
import { loadConfig, type Config } from "../platform/config"
import { listApprovals } from "../platform/db/approvals"
import { migrate } from "../platform/db/migrate"
import { createDb, type Db } from "../platform/db/pool"
import { getRun } from "../platform/db/runs"
import {
  listenTicketChanges,
  type TicketChangeListener,
} from "../platform/db/ticket-changes"
import {
  answerTicketList,
  insertTicketList,
  syncBlockerCards,
} from "../platform/db/tickets"
import { engineRoutes } from "../platform/http/engine-routes"
import { SESSION_COOKIE } from "../platform/http/guards"
import { HttpError, json, type Route } from "../platform/http/router"
import {
  startServer,
  type HttpServer,
  type ServerEngine,
} from "../platform/http/server"
import { loadRegistry, type Registry } from "../platform/registry"
import { createMarkLookup, type MarkLookup } from "../platform/repo/marks"
import {
  createCredentialHealth,
  type CredentialHealth,
} from "../platform/runs/credential-health"
import { createExecutor, type Executor } from "../platform/runs/executor"
import {
  createFakeRunner,
  defaultFixtureDir,
  type FakeRunnerDeps,
} from "../platform/runtime/fake-runner"
import {
  RunNotLiveError,
  type RunHandle,
  type Runner,
} from "../platform/runtime/runner"
import { createTapeRunner, type Tape } from "../platform/runtime/tape-runner"
import { startPostgres } from "../platform/testing/postgres"
import { publishTicketChange } from "../platform/tickets/changes"
import { engineTasks } from "../platform/triggers/engine-tasks"
import {
  startTriggers,
  type EngineTasks,
  type Triggers,
} from "../platform/triggers/queue"

import type { AgentEntry, Pool } from "../platform/define"
import type { GitHubClient } from "../platform/github/app"

export type FakeServiceOptions = {
  /** The port to listen on. 0 asks the system for a free one. */
  port?: number
  /** False starts no agents in code. The default is true. */
  agents?: boolean
  /**
   * A recording of tests/fixtures/sdk, played for each run of an agent with
   * no recordings of its own (see the top of this file).
   */
  recording: string
  /** Milliseconds between two messages of a recording. */
  delayMs: number
  /** Milliseconds before a text or thinking delta. The default is delayMs. */
  deltaDelayMs?: number
  /** The built UI. The default is web/dist. */
  staticDir?: string
  /** The tape that a run of `echo` with the input "tape" plays. */
  tape?: Tape
  /** RUNS_API_TOKEN of the service, so `tiller runs` reaches `tiller dev`. */
  runsToken?: string
  /** TICKETS_API_TOKEN of the service, for `tiller tickets list`. */
  ticketsToken?: string
}

export type FakeService = {
  readonly url: string
  /** The page that signs a browser in and opens the console. */
  readonly signInUrl: string
  /**
   * The secret of the device credential of the service, the value of the
   * session cookie. It stays the same across a restart.
   */
  readonly session: string
  /**
   * The database of the service, for a command of the host that a test
   * runs against it, such as `tiller pair`.
   */
  readonly databaseUrl: string
  /**
   * Stops the service and starts it again on the same port and the same
   * database, as a restart of the real service does.
   */
  restart(): Promise<void>
  stop(): Promise<void>
}

async function recordedLines(dir: string, name: string): Promise<string[]> {
  const text = await readFile(join(dir, `${name}.jsonl`), "utf8")
  return text.split("\n").filter((line) => line.trim() !== "")
}

// ask-two.resume was recorded with `reason` in the match key, so it ends with
// a second defer of the repeat call. Under the rule of spec 5.7 that call
// runs at once. This writes that stream from the recorded lines: the resume
// up to the repeat call, then the result of the call and the end of the run
// from ask-two.resume-2. platform/controls/approvals.test.ts plays the same
// lines.
const twoApproved = "ask-two.resume-approved"

async function writeTwoApproved(dir: string): Promise<void> {
  const resume = await recordedLines(dir, "ask-two.resume")
  const end = await recordedLines(dir, "ask-two.resume-2")
  const lines = [...resume.slice(0, 32), ...end.slice(4, 5), ...end.slice(6)]
  await writeFile(join(dir, `${twoApproved}.jsonl`), `${lines.join("\n")}\n`)
}

// A run that ends with no valid result, as when the model cannot fill the
// schema of its result. Its one text names the fix in a code span, so the
// end card of the run view shows the words of the model and the command.
// The init is the one of notes-plan, so the tools of failing-tool match.
export const noResultInput = "no-result"
export const noResultText =
  "The feeds key is empty, so there is nothing to read. Add feed URLs with `tiller store set failing-tool feeds '[...]'`, then start the run again."
const noResult = "no-result"

function isDelta(m: Record<string, unknown>): boolean {
  return (
    m.type === "stream_event" &&
    (m.event as { type?: string }).type === "content_block_delta"
  )
}

async function writeNoResult(dir: string): Promise<void> {
  const [init] = await recordedLines(dir, "notes-plan")
  const text = (await recordedLines(dir, "text")).map(
    (line) => JSON.parse(line) as Record<string, unknown>,
  )
  const firstDelta = text.findIndex(isDelta)
  const recorded = text[firstDelta]
  if (recorded === undefined)
    throw new Error("The text recording has no delta.")
  const delta = structuredClone(recorded) as {
    event: { delta: { text: string } }
  }
  delta.event.delta.text = noResultText
  const lines: unknown[] = []
  for (const [index, message] of text.entries()) {
    if (message.type === "system" && message.subtype === "init") continue
    if (isDelta(message)) {
      if (index === firstDelta) lines.push(delta)
      continue
    }
    if (message.type === "assistant") {
      const next = structuredClone(message) as {
        message: { content: { type: string; text?: string }[] }
      }
      next.message.content = [{ type: "text", text: noResultText }]
      lines.push(next)
      continue
    }
    if (message.type === "result") {
      // A failed result has no `result` field.
      const rest: Record<string, unknown> = { ...message }
      delete rest.result
      lines.push({
        ...rest,
        subtype: "error_max_structured_output_retries",
        is_error: true,
        errors: ["The model did not give a valid result after 2 tries."],
      })
      continue
    }
    lines.push(message)
  }
  const body = [init, ...lines.map((line) => JSON.stringify(line))]
  await writeFile(join(dir, `${noResult}.jsonl`), `${body.join("\n")}\n`)
}

// The input of an echo run that plays live-run: it thinks, runs a command
// that fails at once, runs a slower one, and answers. Between two model
// requests its spend drops, as the spend of the model proxy does.
export const liveRunInput = "live-run"

// The input of an echo run that plays live-run and holds its second model
// call until a test opens its gate (gatePath). In live-run.jsonl that call
// is the one after the result of the first Bash command (`number === 2`
// below). The model reads a steer at its next call, and the first command
// fails at once: the call after it starts about 0.7s after the command. A
// steer in that command could be read before a slow page showed it in the
// queue. The gate keeps it queued until the test has seen it.
export const heldSteerInput = "live-run-held"

// The input of an echo run that plays the tape of the options.
export const tapeInput = "tape"

// The time before each input delta of live-run. A model writes the second
// command in about 1s (spec "a live run page that does not flicker or jump",
// 2.1: 0.7-1.2s), and the recording has 24 deltas for it, so the command
// grows in the page as it does in a real run.
const liveRunInputDeltaMs = 40

// The time before each model message of live-run: the time to the first
// token of a model request. Artificial Analysis measured 0.66-1.02s for Claude
// Haiku 4.5 across its API providers, so 600ms is the low end. Without it a
// fake reply starts 0.3s after a call ends, sooner than any real one.
const liveRunRequestMs = 600

// The same time before each model message of a run of ask-agent with the
// input "paced", and of each run of budget-agent. The real defer-allow run
// took 1.9s from its start to its defer (its duration_ms). With only
// delayMs, the run showed "Running" for 67ms before "Waiting", a flash that
// no real run has. The other ask runs stay fast, for the tests of the
// controls.
const askRequestMs = liveRunRequestMs
const pacedInput = "paced"

// The run of pr-agent: echo-read with its one call renamed to pr.open, which
// returns an example pull request URL. The follow-up plays the text
// recording under the same init, so the tools of the child match the agent.
const prOpen = "pr-open"
const prFollowUp = "pr-follow-up"

// A change that matches nothing is an error, so a new recording of
// echo-read does not leave a half renamed stream.
function swap(text: string, from: string | RegExp, to: string): string {
  const next =
    typeof from === "string"
      ? text.replaceAll(from, to)
      : text.replace(from, to)
  if (next === text) throw new Error(`echo-read has no ${String(from)}.`)
  return next
}

async function writePrAgent(dir: string): Promise<void> {
  let read = await readFile(join(dir, "echo-read.jsonl"), "utf8")
  read = swap(read, "mcp__demo__read_note", "mcp__pr__open")
  read = swap(read, '"name":"demo"', '"name":"pr"')
  read = swap(
    read,
    /name(\\?")(: ?)(\\?")groceries/g,
    "title$1$2$3Add the packing list",
  )
  read = swap(
    read,
    "Note groceries: eggs, milk, bread.",
    "Opened https://github.com/example/repo/pull/7",
  )
  read = swap(
    read,
    "The note says: eggs, milk, bread.",
    "I opened the pull request.",
  )
  read = swap(read, "The note says", "I opened")
  read = swap(read, ": eggs, milk,", " the pull")
  read = swap(read, " bread.", " request.")
  await writeFile(join(dir, `${prOpen}.jsonl`), read)
  const [init] = read.split("\n")
  const text = (await recordedLines(dir, "text")).filter(
    (line) => !line.includes('"subtype":"init"'),
  )
  await writeFile(
    join(dir, `${prFollowUp}.jsonl`),
    `${[init, ...text].join("\n")}\n`,
  )
}

// The run of handoff-agent: the structured-output recording, with a handoff
// task in its result.
const handoffOffer = "handoff-offer"

async function writeHandoffOffer(dir: string): Promise<void> {
  const text = await readFile(join(dir, "structured-output.jsonl"), "utf8")
  const offered = swap(
    text,
    '"label":"Sea weather"}',
    '"label":"Sea weather","handoff":{"task":"Open a pull request for the fix."}}',
  )
  await writeFile(join(dir, `${handoffOffer}.jsonl`), offered)
}

// The input of an ask-agent run that starts only when a test says so: when
// the file at gatePath exists. So the page can follow the run stream before
// the first event, and see each event live.
export const gatedInput = "gated"

/** The file that lets a gated run start. */
export function gatePath(runId: string): string {
  return join(tmpdir(), `fake-service-gate-${runId}`)
}

// After 30s the run starts anyway, so a test that failed before it opened
// the gate holds no live run slot.
async function gateOpens(runId: string): Promise<void> {
  const until = Date.now() + 30_000
  while (Date.now() < until) {
    const open = await stat(gatePath(runId)).then(
      () => true,
      () => false,
    )
    if (open) break
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  await rm(gatePath(runId), { force: true })
}

// A handle for a stream that starts after a read of the database. The run
// takes no steer before its stream starts.
function lateHandle(runId: string, ready: Promise<RunHandle>): RunHandle {
  let handle: RunHandle | null = null
  void ready.then((started) => (handle = started))
  return {
    events: {
      async *[Symbol.asyncIterator]() {
        yield* (await ready).events
      },
    },
    outcome: ready.then((started) => started.outcome),
    steer(text) {
      if (handle === null) throw new RunNotLiveError(runId)
      return handle.steer(text)
    },
    removeSteer: async (id) => (await ready).removeSteer(id),
    interrupt: async () => (await ready).interrupt(),
  }
}

// One runner for all fixture agents. The fake runner picks its recordings by
// agent only, and it does not see the answer of the owner. This runner picks
// by the input of the run too, and reads the answer before a resume.
function fixtureRunner(
  db: Db,
  base: Omit<FakeRunnerDeps, "recordings" | "runTools">,
  recording: string,
  tape: Tape | undefined,
): Runner {
  const play = (
    start: string,
    resumes: string[] = [],
    runTools = false,
    requestDelayMs?: number,
  ): Runner =>
    createFakeRunner({
      ...base,
      recordings: { start, resumes },
      runTools,
      ...(requestDelayMs === undefined ? {} : { requestDelayMs }),
    })
  const fallback = play(recording)
  const liveRun = createFakeRunner({
    ...base,
    recordings: { start: "live-run" },
    inputDeltaDelayMs: liveRunInputDeltaMs,
    requestDelayMs: liveRunRequestMs,
  })
  const liveRunHeld = createFakeRunner({
    ...base,
    recordings: { start: "live-run" },
    inputDeltaDelayMs: liveRunInputDeltaMs,
    requestDelayMs: liveRunRequestMs,
    beforeModelCall: async ({ runId, number }) => {
      if (number === 2) await gateOpens(runId)
    },
  })
  // The first run of failing-tool runs its tool handler, so it fails at
  // step 4. A retry is a new run with its own runner: it plays echo-read with
  // the recorded tool result, so the retry passes. The handler fails on
  // groceries for as long as this process runs, and a browser test cannot
  // reach failOn of the agent in this process.
  const taped = tape === undefined ? null : createTapeRunner({ tape })
  const failing = play("notes-plan", [], true)
  const failingRetry = play("notes-plan", ["echo-read"])
  const failingNoResult = play(noResult)
  const prRun = play(prOpen, [prFollowUp], true)
  const handoffRun = play(handoffOffer)
  const askTwo = play("ask-two.start", [twoApproved])
  const askApproved = play("defer-allow.start", ["defer-allow.resume"])
  const askDenied = play("defer-allow.start", ["defer-deny.resume"])
  const pacedApproved = play(
    "defer-allow.start",
    ["defer-allow.resume"],
    false,
    askRequestMs,
  )
  const pacedDenied = play(
    "defer-allow.start",
    ["defer-deny.resume"],
    false,
    askRequestMs,
  )
  // The runs that started with two calls in one turn, and the paced runs.
  const twoCalls = new Set<string>()
  const paced = new Set<string>()

  return {
    start(input) {
      if (input.agent.id === "failing-tool") {
        return input.context.input === noResultInput
          ? failingNoResult.start(input)
          : failing.start(input)
      }
      if (input.agent.id === "pr-agent") return prRun.start(input)
      if (input.agent.id === "handoff-agent") return handoffRun.start(input)
      if (input.agent.id === "echo" && input.context.input === liveRunInput) {
        return liveRun.start(input)
      }
      if (input.agent.id === "echo" && input.context.input === heldSteerInput) {
        return liveRunHeld.start(input)
      }
      if (
        taped !== null &&
        input.agent.id === "echo" &&
        input.context.input === tapeInput
      ) {
        return taped.start(input)
      }
      const ask =
        input.agent.id === "budget-agent" ||
        (input.agent.id === "ask-agent" && input.context.input === pacedInput)
      if (ask) {
        paced.add(input.run.id)
        return pacedApproved.start(input)
      }
      if (input.agent.id !== "ask-agent") return fallback.start(input)
      if (input.context.input === gatedInput) {
        return lateHandle(
          input.run.id,
          gateOpens(input.run.id).then(() => askApproved.start(input)),
        )
      }
      if (input.context.input !== "two") return askApproved.start(input)
      twoCalls.add(input.run.id)
      return askTwo.start(input)
    },
    resume(input) {
      if (input.agent.id === "failing-tool") return failingRetry.resume(input)
      if (input.agent.id === "pr-agent") return prRun.resume(input)
      const ask = paced.has(input.run.id)
      if (input.agent.id !== "ask-agent" && !ask) {
        return fallback.resume(input)
      }
      if (twoCalls.has(input.run.id)) return askTwo.resume(input)
      const denied = listApprovals(db, input.run.id).then(
        (approvals) => approvals.some((a) => a.state === "denied"),
        // The stream of an approval also ends the run, so a failed read
        // leaves no run open.
        () => false,
      )
      const [yes, no] = ask
        ? [pacedDenied, pacedApproved]
        : [askDenied, askApproved]
      return lateHandle(
        input.run.id,
        denied.then((one) => (one ? yes : no).resume(input)),
      )
    },
  }
}

// The answer of the fake model API to a check: 401 for a pool that a test
// refused, 200 for any other. It answers after a short wait, as a real check
// does, so the spinner of "Check now" shows.
const checkDelayMs = 600

function fakeCredentials(): {
  refused: Set<Pool>
  fetch: (request: Request) => Promise<Response>
} {
  const refused = new Set<Pool>()
  return {
    refused,
    fetch: async (request) => {
      const pool: Pool = request.headers.has("authorization") ? "plan" : "api"
      await new Promise((resolve) => setTimeout(resolve, checkDelayMs))
      return new Response(null, { status: refused.has(pool) ? 401 : 200 })
    },
  }
}

function poolOf(value: string | undefined): Pool {
  if (value === "plan" || value === "api") return value
  throw new HttpError(404, "not_found", "The pool is plan or api.")
}

function fakeCredentialRoutes(
  health: CredentialHealth,
  refused: Set<Pool>,
): Route[] {
  return [
    {
      method: "POST",
      path: "/api/fake/credentials/:pool/refuse",
      handler: async ({ params, url }) => {
        const pool = poolOf(params.pool)
        const runId = url.searchParams.get("run")
        if (runId === null) {
          throw new HttpError(400, "bad_request", "Name a run with ?run=.")
        }
        refused.add(pool)
        const paused = await health.pause(pool, {
          runId,
          cause: {
            layer: "model_api",
            status: 401,
            errorType: "authentication_error",
            upstreamRequestId: null,
            requestId: null,
            limits: [],
          },
        })
        return json({ paused })
      },
    },
    {
      method: "POST",
      path: "/api/fake/credentials/:pool/fix",
      handler: ({ params }) => {
        refused.delete(poolOf(params.pool))
        return json({ fixed: true })
      },
    },
  ]
}

// The sign-in of a browser. The pairing page of the hub comes in a later
// issue, and a fake service has no owner to pair, so this route hands the
// credential of the service to any browser that opens it. A real hub never
// has this route.
function devSignInRoute(session: () => string | undefined): Route {
  return {
    method: "GET",
    path: "/dev/sign-in",
    public: true,
    handler: () => {
      const secret = session()
      if (secret === undefined) {
        throw new HttpError(503, "unavailable", "The service is starting.")
      }
      return new Response(null, {
        status: 303,
        headers: {
          location: "/",
          // The cookie of sign-in spec 5.5, with no Max-Age: it ends with
          // the browser, as the fake service does.
          "set-cookie": `${SESSION_COOKIE}=${secret}; Path=/; Secure; HttpOnly; SameSite=Strict`,
        },
      })
    },
  }
}

// Pairs the one device of the service, as the pairing page will.
async function pairDevice(db: Db): Promise<string> {
  const { code } = await createPairing(db, { kind: "device", createdBy: null })
  const result = await redeemPairing(db, createRedeemLimiter(), {
    code,
    kind: "device",
    client: "browser",
    name: "Fake service browser",
  })
  if (!result.ok) throw new Error(`The device pairing failed: ${result.error}`)
  return result.credential.secret
}

type App = {
  readonly url: string
  /** The bound port: the system picks it when the start asked for 0. */
  readonly port: number
  stop(): Promise<void>
}

// The agent whose budget the executor checks, for the guard of a budget
// approval. The executor of the fake service sees no limit on any other
// agent, so a test that plays many runs of echo never queues them.
const budgetAgentId = "budget-agent"
// A limit that no run reaches. A finite one, as a hold record stores its
// limits as JSON.
const noLimitUsd = 1_000_000_000

function withNoLimit<A extends AgentEntry>(entry: A): A {
  if (entry.kind !== "agent" || entry.id === budgetAgentId) return entry
  const budget =
    entry.pool === "plan"
      ? { ...entry.budget, usdPerWeek: noLimitUsd }
      : { ...entry.budget, usdPerMonth: noLimitUsd }
  return { ...entry, budget }
}

function onlyBudgetOf(registry: Registry): Registry {
  return {
    ...registry,
    list: () => registry.list().map(withNoLimit),
    agents: () => registry.agents().map(withNoLimit),
    get: (id) => {
      const entry = registry.get(id)
      return entry === undefined ? undefined : withNoLimit(entry)
    },
    getAgent: (id) => {
      const agent = registry.getAgent(id)
      return agent === undefined ? undefined : withNoLimit(agent)
    },
  }
}

// An invented icon: a rounded square with a ring.
const fakeIcon = new TextEncoder().encode(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#0f766e"/><circle cx="16" cy="16" r="8" fill="none" stroke="#ccfbf1" stroke-width="4"/></svg>',
)

/** The tree and contents APIs of GitHub, for the repository marks. */
const fakeIcons: Pick<GitHubClient, "request"> = {
  request: async (repo, path) =>
    repo.toLowerCase() !== seedRepository
      ? Response.json({ message: "Not Found" }, { status: 404 })
      : path === "git/trees/HEAD?recursive=1"
        ? Response.json({
            tree: [
              {
                type: "blob",
                path: "public/favicon.svg",
                size: fakeIcon.byteLength,
              },
            ],
          })
        : path === "contents/public/favicon.svg"
          ? Response.json({
              type: "file",
              encoding: "base64",
              size: fakeIcon.byteLength,
              content: Buffer.from(fakeIcon).toString("base64"),
            })
          : Response.json({ message: "Not Found" }, { status: 404 }),
}

/** The invented repository of the seeded ticket list. */
export const seedRepository = "example-org/widgets"

/**
 * Stores one approved ticket list whose outside blocker closed as not
 * planned, so its card asks the owner: one ticket question. Two tickets wait
 * on the blocker, one directly and one through the first.
 */
async function seedTicketQuestion(db: Db): Promise<void> {
  const blocker = {
    nodeId: "I_widgets_19",
    repository: seedRepository,
    number: 19,
  }
  const list = await insertTicketList(db, {
    repository: seedRepository,
    specIssue: 20,
    items: [
      {
        issueNumber: 21,
        nodeId: "I_widgets_21",
        title: "Add a size field to the widget",
        body: "Store the size of each widget.",
        blockedBy: [blocker],
      },
      {
        issueNumber: 22,
        nodeId: "I_widgets_22",
        title: "Show the widget size in the list",
        body: "Show the stored size in the widget list.",
        blockedBy: [
          { nodeId: "I_widgets_21", repository: seedRepository, number: 21 },
        ],
      },
    ],
  })
  const approved = await answerTicketList(db, {
    listId: list.id,
    answer: "approve",
    version: list.version,
  })
  if (!approved.answered) {
    throw new Error(
      `The seeded ticket list was not approved: ${approved.reason}`,
    )
  }
  await syncBlockerCards(db, list.id, [{ ...blocker, closed: "not_planned" }])
}

type FakeEngine = {
  server: ServerEngine
  tasks: EngineTasks
  routes: Route[]
  stop(): Promise<void>
}

// The agents in code of the fake service: the fixture agents, the executor
// that plays their recordings, and the credential health.
async function startFakeEngine(
  db: Db,
  config: Config,
  fixtureDir: string,
  options: FakeServiceOptions,
): Promise<FakeEngine> {
  const registry = await loadRegistry(
    join(import.meta.dir, "../tests/fixtures/agents"),
  )
  const credentials = fakeCredentials()
  const credentialHealth = createCredentialHealth({
    db,
    credentials: { planToken: "fake-plan-token", apiKey: "fake-api-key" },
    fetch: credentials.fetch,
  })
  let executor: Executor | undefined
  const stop = async () => {
    await executor?.close()
    credentialHealth.close()
  }
  try {
    await credentialHealth.recover()
    const live = createExecutor({
      db,
      credentialHealth,
      registry: onlyBudgetOf(registry),
      runner: fixtureRunner(
        db,
        {
          fixtureDir,
          delayMs: options.delayMs,
          deltaDelayMs: options.deltaDelayMs,
        },
        options.recording,
        options.tape,
      ),
      liveRunLimit: config.liveRunLimit,
      // The budget of budget-agent only, as the service checks it. No pool
      // cap or plan ceiling holds a run: the Usage screen reads the caps of
      // the config, and the executor does not.
      budget: {
        planCeiling: noLimitUsd,
        apiCreditMonthlyUsd: noLimitUsd,
      },
    })
    executor = live
    // The answer of a budget-agent card resumes after a wait, as a resume
    // queued behind the live run limit does. The guard of a budget deny
    // needs that gap to see the state the card leaves.
    const answered = {
      ...live,
      resume(runId: string) {
        void getRun(db, runId).then(
          (run) => {
            if (run?.agentId !== "budget-agent") return live.resume(runId)
            setTimeout(() => live.resume(runId), askRequestMs)
          },
          () => live.resume(runId),
        )
      },
    }
    return {
      server: engineRoutes({
        config,
        registry,
        db,
        executor: answered,
        credentialHealth,
      }),
      tasks: engineTasks({ db, registry, executor: live }),
      routes: fakeCredentialRoutes(credentialHealth, credentials.refused),
      stop,
    }
  } catch (error) {
    await stop()
    throw error
  }
}

// The part of the service that a restart stops and starts again: the pool,
// the agents in code, the server and the queue. Postgres and the recordings
// stay.
async function startApp(
  databaseUrl: string,
  port: number,
  fixtureDir: string,
  options: FakeServiceOptions,
  session: () => string | undefined,
): Promise<App> {
  const config = loadConfig({
    DATABASE_URL: databaseUrl,
    // The origin check takes the local hosts at the bound port, so the
    // public origin is a name that no request uses. It is https as a real
    // hub is. The client does not check the scheme of a pairing link.
    PUBLIC_ORIGIN: "https://fake-service.invalid",
    // The Usage screen needs a cap to show the agent plan dollars against.
    AGENT_PLAN_USD_PER_WEEK: "20",
    // loadConfig drops an empty value, so a dev run with no token stays
    // as it was.
    RUNS_API_TOKEN: options.runsToken,
    TICKETS_API_TOKEN: options.ticketsToken,
  })
  await migrate(config.databaseUrl)
  const db = createDb(config.databaseUrl)
  let engine: FakeEngine | undefined
  let server: HttpServer | undefined
  let triggers: Triggers | undefined
  let ticketChanges: TicketChangeListener | undefined
  let markLookup: MarkLookup | undefined
  const stop = async () => {
    // The queue stops first, so no slot starts a run during the stop.
    await triggers?.stop()
    await markLookup?.stop()
    // The live runs end first: they write to the pool. A new run gets 503
    // once the executor is closed. The pool closes after the server.
    await engine?.stop()
    await server?.stop()
    await ticketChanges?.stop()
    await db.close()
  }
  try {
    if (options.agents !== false) {
      engine = await startFakeEngine(db, config, fixtureDir, options)
    }
    markLookup = createMarkLookup({ db, github: fakeIcons, everyMs: 2000 })
    markLookup.start()
    // The server binds the port itself. A port that a probe found and closed
    // can go to another process before the bind, as to the Postgres of the
    // same start or to a parallel browser worker.
    server = startServer({
      config,
      port,
      deps: { db, markLookup, engine: engine?.server },
      routes: [...(engine?.routes ?? []), devSignInRoute(session)],
      staticDir: options.staticDir ?? join(import.meta.dir, "../web/dist"),
    })
    triggers = await startTriggers({
      databaseUrl: config.databaseUrl,
      db,
      engine: engine?.tasks,
    })
    if (engine !== undefined) {
      ticketChanges = listenTicketChanges(
        config.databaseUrl,
        publishTicketChange,
      )
    }
    return { url: server.url, port: server.port, stop }
  } catch (error) {
    await stop()
    throw error
  }
}

export async function startFakeService(
  options: FakeServiceOptions,
): Promise<FakeService> {
  // The recordings, plus the streams that this file writes next to them.
  const fixtureDir = await mkdtemp(join(tmpdir(), "fake-service-"))
  const postgres = await startPostgres().catch(async (error: unknown) => {
    await rm(fixtureDir, { recursive: true, force: true })
    throw error
  })
  let app: App
  let session: string | undefined
  const sessionOf = () => session
  try {
    await cp(defaultFixtureDir, fixtureDir, { recursive: true })
    await writeTwoApproved(fixtureDir)
    await writeNoResult(fixtureDir)
    await writePrAgent(fixtureDir)
    await writeHandoffOffer(fixtureDir)
    app = await startApp(
      postgres.url,
      options.port ?? 0,
      fixtureDir,
      options,
      sessionOf,
    )
  } catch (error) {
    await postgres.stop()
    await rm(fixtureDir, { recursive: true, force: true })
    throw error
  }
  // Once, on the first start: a restart keeps the database.
  const seedDb = createDb(postgres.url)
  try {
    if (options.agents !== false) await seedTicketQuestion(seedDb)
    session = await pairDevice(seedDb)
  } catch (error) {
    await app.stop()
    await postgres.stop()
    await rm(fixtureDir, { recursive: true, force: true })
    throw error
  } finally {
    await seedDb.close()
  }
  const secret = session
  return {
    url: app.url,
    signInUrl: new URL("/dev/sign-in", app.url).href,
    session: secret,
    databaseUrl: postgres.url,
    async restart() {
      // The same port, so an open page and its url stay right. Another process
      // can still take the port between the stop and the new bind, as with a
      // restart of the real service. That window is short and rare.
      const { port } = app
      await app.stop()
      app = await startApp(postgres.url, port, fixtureDir, options, sessionOf)
    },
    async stop() {
      await app.stop()
      await postgres.stop()
      await rm(fixtureDir, { recursive: true, force: true })
    },
  }
}
