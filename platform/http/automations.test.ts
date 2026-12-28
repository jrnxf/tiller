// The API of automations, end to end: real credentials and a real Postgres
// with the queue schema (automations spec 5.14).

import {
  type Automation,
  type AutomationList,
  type AutomationRunPage,
  type AutomationSettings,
  PROTOCOL_VERSION,
} from "@jrnxf/tiller/chat/protocol"
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test"
import { runMigrations } from "graphile-worker"

import { automationJobKey } from "../db/automations"
import { copyIndex, copyState } from "../db/copy"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { startServer, type HttpServer } from "./server"
import { loadConfig } from "@/platform/config"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { signIn, type SignedIn } from "@/platform/testing/sign-in"

let postgres: TestPostgres
let db: Db
let server: HttpServer
let device: SignedIn
let macA: SignedIn
let macB: SignedIn

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  // The queue makes its schema at its first start. The store needs it.
  await runMigrations({ connectionString: postgres.url })
  db = createDb(postgres.url)
  const config = loadConfig({
    DATABASE_URL: postgres.url,
    PUBLIC_ORIGIN: "https://tiller.example.com",
  })
  server = startServer({
    config,
    deps: { db },
    port: 0,
  })
  for (const runner of ["mac-a", "mac-b"]) {
    await db.query(
      "INSERT INTO hub_runners (id, name, version) VALUES ($1, 'Mac', $2)",
      [runner, PROTOCOL_VERSION],
    )
  }
  device = await signIn(db)
  macA = await signIn(db, { runner: "mac-a" })
  macB = await signIn(db, { runner: "mac-b" })
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await server?.stop()
  await db?.close()
  await postgres?.stop()
})

beforeEach(async () => {
  await db.query("DELETE FROM automations")
  await db.query("DELETE FROM automation_settings")
})

function send(
  as: SignedIn | null,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  return fetch(`http://127.0.0.1:${server.port}/v1/automations${path}`, {
    method,
    headers: {
      ...(as === null ? {} : { authorization: as.authorization }),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

async function read<T>(response: Response, status = 200): Promise<T> {
  const body: unknown = await response.json()
  expect([response.status, body]).toEqual([status, expect.anything()])
  return body as T
}

/** The status and the code of a refusal. */
async function refusal(response: Response) {
  const body = (await response.json()) as { error?: { code: string } }
  return [response.status, body.error?.code]
}

function runBody(fields: Record<string, unknown> = {}) {
  return {
    kind: "run",
    name: "Check the deploy",
    prompt: "Check that the last deploy is healthy.",
    trigger: {
      kind: "time",
      rule: { type: "cron", cron: "0 9 * * *", timeZone: "America/New_York" },
    },
    madeBy: { kind: "page" },
    runner: "mac-a",
    provider: "claude",
    model: "",
    ...fields,
  }
}

const make = async (as: SignedIn, fields?: Record<string, unknown>) =>
  read<Automation>(await send(as, "POST", "", runBody(fields)), 201)

async function jobsOf(id: string): Promise<Date[]> {
  const rows = await db.query<{ run_at: Date }>(
    "SELECT run_at FROM graphile_worker.jobs WHERE key = $1",
    [automationJobKey(id)],
  )
  return rows.map((row) => row.run_at)
}

/** The count of the "Run now" jobs of an automation. */
async function runNowJobs(id: string): Promise<number> {
  const rows = await db.query(
    `SELECT 1 FROM graphile_worker._private_jobs
     WHERE payload->>'id' = $1 AND payload->>'by' = 'owner'`,
    [id],
  )
  return rows.length
}

/** Gives the hub a copy of a thread of the runner "mac-a" in this mode. */
async function copyThread(thread: string, mode: string): Promise<void> {
  await copyIndex(db, "mac-a", {
    thread,
    log: "log-1",
    seq: 0,
    summary: {
      id: thread,
      runner: "mac-a",
      state: "idle",
      needsYou: false,
      place: {},
      provider: "claude",
      model: "",
      firstAt: null,
      lastAt: null,
      seq: 0,
      archived: false,
    },
  })
  await copyState(db, "mac-a", {
    type: "state",
    thread,
    seq: 0,
    state: {
      state: "idle",
      can: {
        send: { whileBusy: "queue", interrupt: true },
        cancel: true,
        approvals: true,
        attachments: false,
      },
      options: [
        { id: "permissionMode", label: "Mode", value: mode, choices: [] },
      ],
      queued: [],
    },
  })
}

test("an automation runs in a wider mode than the owner's default", async () => {
  const wide = { permissionMode: "bypassPermissions" }
  expect(await refusal(await send(device, "POST", "", runBody(wide)))).toEqual([
    400,
    "mode_too_wide",
  ])
  // Claude with no mode runs the mode of its own settings, which can be any.
  const none = runBody({ permissionMode: "" })
  expect(await refusal(await send(device, "POST", "", none))).toEqual([
    400,
    "invalid",
  ])
  const made = await make(device)
  expect(made.permissionMode).toBe("auto")
  const path = `/${made.id}`
  expect(await refusal(await send(device, "PATCH", path, wide))).toEqual([
    400,
    "mode_too_wide",
  ])
  // "auto" of Codex is narrower than "auto" of Claude: the rank decides, not
  // the name. A lower default holds the next save.
  await send(device, "PATCH", "/settings", { modes: { claude: "default" } })
  expect(
    await refusal(await send(device, "PATCH", path, { name: "B" })),
  ).toEqual([400, "mode_too_wide"])
  const narrowed = { name: "B", permissionMode: "plan" }
  expect(await read(await send(device, "PATCH", path, narrowed))).toMatchObject(
    narrowed,
  )

  // A runner cannot widen the default that holds it.
  const widen = { modes: { claude: "bypassPermissions" } }
  expect((await send(macA, "PATCH", "/settings", widen)).status).toBe(403)

  // A thread in a narrow mode makes no automation in a wider one.
  const thread = crypto.randomUUID()
  await copyThread(thread, "plan")
  const madeBy = { kind: "thread", thread }
  const wider = runBody({ madeBy, permissionMode: "default" })
  expect(await refusal(await send(macA, "POST", "", wider))).toEqual([
    400,
    "mode_too_wide",
  ])
  await make(macA, { madeBy, permissionMode: "plan" })
})

test("a deleted automation still fires", async () => {
  const { id } = await make(device)
  expect(await jobsOf(id)).toHaveLength(1)
  await read(await send(device, "DELETE", `/${id}`))
  expect(await jobsOf(id)).toEqual([])
  const { automations } = await read<AutomationList>(
    await send(device, "GET", ""),
  )
  expect(automations).toEqual([])
  // A late change of an open form must not arm it again.
  const late = await send(device, "PATCH", `/${id}`, { trigger: hourly })
  expect(late.status).toBe(404)
  expect(await jobsOf(id)).toEqual([])
})

const hourly = {
  kind: "time",
  rule: { type: "cron", cron: "0 * * * *", timeZone: "Etc/UTC" },
}

test("a label trigger with no label name saves", async () => {
  const repository = "Octo/Shop"
  const github = (event: string, filter: Record<string, unknown> = {}) => ({
    kind: "event",
    source: "github",
    event,
    filter: { repository, ...filter },
  })
  for (const trigger of [
    github("label.added"),
    github("label.added", { label: " " }),
    github("label.added", { label: "bug", mine: true }),
    github("issue.opened", { branch: "main" }),
    github("check.failed", { branch: "main", pullRequests: true }),
    github("check.failed", { from: "anyone" }),
    github("issue.opened", { repository: "octo" }),
  ]) {
    const body = runBody({ trigger })
    expect(await refusal(await send(device, "POST", "", body))).toEqual([
      400,
      "invalid",
    ])
  }

  // GitHub ignores the case of a name, so the service keeps one form.
  for (const [trigger, words] of [
    [github("pull_request.opened"), "When a pull request opens in octo/shop"],
    [
      github("issue.opened", { from: "anyone", mine: true }),
      "When an issue opens in octo/shop",
    ],
    [
      github("label.added", { label: "Bug" }),
      "When the label bug is added in octo/shop",
    ],
    [
      github("check.failed"),
      "When a check fails on the default branch of octo/shop",
    ],
    [
      github("check.failed", { branch: "Release" }),
      "When a check fails on Release of octo/shop",
    ],
    [
      github("check.failed", { pullRequests: true, from: "anyone" }),
      "When a check fails on a pull request of octo/shop",
    ],
  ] as const) {
    const { id } = await make(device, { trigger })
    expect(
      await read<Automation>(await send(device, "GET", `/${id}`)),
    ).toMatchObject({ words, state: "active", nextAt: null, next: [] })
  }
})

test("a runner starts an automation of another Mac with its report", async () => {
  const trigger = {
    kind: "event",
    source: "github",
    event: "check.failed",
    filter: { repository: "octo/shop" },
  }
  const { id } = await make(device, { trigger })
  const key = "github:check.failed:octo/shop:main:1a2b3c4"
  const report = {
    readAt: Date.now(),
    github: "ok",
    repositories: { "octo/shop": "ok" },
    events: [
      {
        event: "check.failed",
        key,
        at: Date.now(),
        repository: "octo/shop",
        branch: "main",
        defaultBranch: true,
        head: "1a2b3c4",
        link: "https://github.com/octo/shop/commit/1a2b3c4",
        private: false,
      },
    ],
  }
  const claims = () =>
    db.query("SELECT state FROM automation_events WHERE automation_id = $1", [
      id,
    ])

  // The answer names the key, or the runner would report it again for ever.
  const other = await send(macB, "POST", "/events", report)
  expect(await read(other)).toEqual({ taken: [key] })
  expect(await refusal(await send(device, "POST", "/events", report))).toEqual([
    403,
    "forbidden",
  ])
  expect(await claims()).toEqual([])

  const own = await send(macA, "POST", "/events", report)
  expect(await read(own)).toEqual({ taken: [key] })
  expect(await claims()).toEqual([{ state: "waits" }])
})

test("a restore brings back an automation with no job", async () => {
  const made = await make(device)
  await send(device, "DELETE", `/${made.id}`)
  const back = await read<Automation>(
    await send(device, "POST", `/${made.id}/restore`),
  )
  expect(back).toMatchObject({ state: "active", deletedAt: null })
  expect(await jobsOf(made.id)).toEqual([new Date(back.nextAt ?? 0)])
})

test("the link of an old push to a deleted automation leads nowhere", async () => {
  const { id } = await make(device)
  await send(device, "DELETE", `/${id}`)
  const deleted = await read<Automation>(await send(device, "GET", `/${id}`))
  expect(deleted.deletedAt).not.toBeNull()
  // Its runner must not go on with it.
  expect((await send(macA, "GET", `/${id}`)).status).toBe(404)
  // No restore can take this one back, so the view must not offer it.
  await db.query(
    "UPDATE automations SET deleted_at = now() - interval '31 days'",
  )
  expect((await send(device, "GET", `/${id}`)).status).toBe(404)
})

test("a run whose thread is gone links to an error page", async () => {
  const { id } = await make(device)
  const [live, gone] = [crypto.randomUUID(), crypto.randomUUID()]
  await copyThread(live, "default")
  await db.query(
    `INSERT INTO automation_runs (automation_id, slot_key, due_at, outcome, thread)
     VALUES ($1, 'a', '2027-01-01T09:00Z', 'ran', $2),
            ($1, 'b', '2027-01-02T09:00Z', 'ran', $3)`,
    [id, live, gone],
  )
  const { runs } = await read<AutomationRunPage>(
    await send(device, "GET", `/${id}/runs`),
  )
  expect(runs.map(({ threadOpens }) => threadOpens)).toEqual([false, true])
})

test("a device without a credential reads the automations", async () => {
  const { id } = await make(device)
  for (const path of ["", `/${id}`, `/${id}/runs`, "/settings"]) {
    expect(await refusal(await send(null, "GET", path))).toEqual([
      401,
      "signin_required",
    ])
    expect((await send(device, "GET", path)).status).toBe(200)
  }
})

test("a runner reads, changes or starts the automation of another Mac", async () => {
  const { id } = await make(device)
  const list = async (as: SignedIn) =>
    (await read<AutomationList>(await send(as, "GET", ""))).automations.length
  expect([await list(macA), await list(macB)]).toEqual([1, 0])
  for (const [method, path, body] of [
    ["GET", ""],
    ["GET", "/runs"],
    ["PATCH", "", { prompt: "Delete it all." }],
    ["POST", "/pause"],
    ["POST", "/run"],
    ["DELETE", ""],
  ] as const) {
    const response = await send(macB, method, `/${id}${path}`, body)
    expect([method, path, response.status]).toEqual([method, path, 404])
  }
  expect(await runNowJobs(id)).toBe(0)
  expect((await send(macA, "POST", `/${id}/run`)).status).toBe(200)
  expect(await runNowJobs(id)).toBe(1)
  const madeBy = { kind: "thread", thread: crypto.randomUUID() }
  const other = await send(macB, "POST", "", runBody({ madeBy }))
  expect(other.status).toBe(403)
  const moved = await send(macA, "PATCH", `/${id}`, { runner: "mac-b" })
  expect(moved.status).toBe(403)
  // The mailbox sends a run to the runner of its thread, so a thread of
  // another Mac would take the prompt there.
  const thread = crypto.randomUUID()
  await copyThread(thread, "auto")
  const theirs = { madeBy, runner: "mac-b", thread, result: "continue" }
  expect(await refusal(await send(macB, "POST", "", runBody(theirs)))).toEqual([
    400,
    "invalid",
  ])
  const own = await make(macB, { madeBy, runner: "mac-b" })
  const aimed = await send(macB, "PATCH", `/${own.id}`, { thread })
  expect(await refusal(aimed)).toEqual([400, "invalid"])
  // No refusal of a rule tells another Mac that the automation is there.
  await db.query(
    "UPDATE automations SET state = 'ended', next_at = NULL WHERE id = $1",
    [own.id],
  )
  expect((await send(macA, "POST", `/${own.id}/resume`)).status).toBe(404)
  expect(await read(await send(device, "GET", `/${id}`))).toMatchObject({
    runner: "mac-a",
    state: "active",
    prompt: "Check that the last deploy is healthy.",
  })
})

test("an automation that moved to another Mac still works on the old one", async () => {
  const thread = crypto.randomUUID()
  await copyThread(thread, "auto")
  const madeBy = { kind: "thread", thread }
  const { id } = await make(macA, { madeBy, thread, result: "continue" })
  const path = `/${id}`
  expect(
    await read(await send(device, "PATCH", path, { runner: "mac-b", thread })),
  ).toMatchObject({ runner: "mac-b", thread: null })
  // The folder of a thread cannot change either.
  await db.query("UPDATE automations SET thread = $2 WHERE id = $1", [
    id,
    thread,
  ])
  const place = { folder: "/home/user/api" }
  expect(
    await read(await send(device, "PATCH", path, { place })),
  ).toMatchObject({ place, thread: null })
  // Its new Mac can change it, though its maker is on the old one.
  await read(await send(macB, "PATCH", path, { name: "Moved" }))
})

test("a twin of a thread is refused with no way to the first one", async () => {
  const madeBy = { kind: "thread", thread: crypto.randomUUID() }
  const first = await make(macA, { madeBy })
  const response = await send(macA, "POST", "", runBody({ madeBy }))
  expect(await read(response, 400)).toMatchObject({
    error: { code: "name_taken" },
    automation: { id: first.id },
  })
})

test("a limit that the owner set does not hold a save", async () => {
  const quarter = {
    kind: "time",
    rule: { type: "cron", cron: "*/15 * * * *", timeZone: "Etc/UTC" },
  }
  const body = runBody({ trigger: quarter })
  expect(await refusal(await send(device, "POST", "", body))).toEqual([
    400,
    "too_often",
  ])
  const limits = { minGapMs: 15 * 60_000, runsPerDay: 96 }
  await send(device, "PATCH", "/settings", { limits })
  // A second patch keeps the first one.
  const settings = await read<AutomationSettings>(
    await send(device, "PATCH", "/settings", { defaults: { quiet: false } }),
  )
  expect(settings).toMatchObject({ limits, defaults: { quiet: false } })
  expect(await make(device, { trigger: quarter })).toMatchObject({
    quiet: false,
    dailyCap: 96,
  })
})

test("a change that does not fit a reminder answers 500", async () => {
  const reminder = {
    kind: "reminder",
    name: "Deploy",
    prompt: "Check the deploy.",
    trigger: hourly,
    madeBy: { kind: "page" },
  }
  const { id } = await read<Automation>(
    await send(device, "POST", "", reminder),
    201,
  )
  for (const patch of [
    { model: "sonnet" },
    { prompt: "a".repeat(201) },
    { runner: "mac-a" },
    { name: "a\0b" },
  ]) {
    const response = await send(device, "PATCH", `/${id}`, patch)
    expect(await refusal(response)).toEqual([400, "invalid"])
  }
})

test("a reminder on an event saves with no Mac that reads GitHub", async () => {
  const trigger = {
    kind: "event",
    source: "github",
    event: "check.failed",
    filter: { repository: "octo/shop" },
  }
  const reminder = {
    kind: "reminder",
    name: "Main is red",
    prompt: "Look at main.",
    madeBy: { kind: "page" },
  }
  const post = (body: object) =>
    send(device, "POST", "", { ...reminder, ...body })
  expect(await refusal(await post({ trigger }))).toEqual([400, "invalid"])
  const made = await read<Automation>(
    await post({ trigger, runner: "mac-a" }),
    201,
  )
  expect(made).toMatchObject({ runner: "mac-a", thread: null })
  const patch = (id: string, body: object) =>
    send(device, "PATCH", `/${id}`, body)
  expect(await refusal(await patch(made.id, { runner: null }))).toEqual([
    400,
    "invalid",
  ])
  const timed = await read<Automation>(await post({ trigger: hourly }), 201)
  expect(await refusal(await patch(timed.id, { trigger }))).toEqual([
    400,
    "invalid",
  ])
  await read(await patch(timed.id, { trigger, runner: "mac-a" }))
})

test("a run that waits on the owner hides behind the due times it skips", async () => {
  const { id } = await make(device)
  await db.query(
    `INSERT INTO automation_runs (automation_id, slot_key, due_at, outcome, reason, waits_since)
     VALUES ($1, 'a', '2027-01-01T09:00Z', 'ran', NULL, NULL),
            ($1, 'b', '2027-01-02T09:00Z', 'waits', NULL, '2027-01-02T09:05Z'),
            ($1, 'c', '2027-01-03T09:00Z', 'skipped', 'waits_on_you', NULL)`,
    [id],
  )
  const { automations } = await read<AutomationList>(
    await send(device, "GET", ""),
  )
  expect(automations[0]?.lastRun?.outcome).toBe("waits")

  // The history holds each row once, newest first, across its pages.
  const outcomes: (string | null)[] = []
  let before = ""
  for (;;) {
    const page = await read<AutomationRunPage>(
      await send(device, "GET", `/${id}/runs?limit=2${before}`),
    )
    outcomes.push(...page.runs.map((run) => run.outcome))
    if (page.next === null) break
    before = `&before=${page.next}`
  }
  expect(outcomes).toEqual(["skipped", "waits", "ran"])
})

test("an open app keeps the old list after a save", async () => {
  const stop = new AbortController()
  const response = await fetch(`http://127.0.0.1:${server.port}/api/events`, {
    headers: { authorization: device.authorization },
    signal: stop.signal,
  })
  const frames = response.body?.pipeThrough(new TextDecoderStream()).getReader()
  if (frames === undefined) throw new Error("The stream has no body.")
  let text = ""
  const until = async (event: string) => {
    while (!text.includes(`event: ${event}\n`)) {
      const { done, value } = await frames.read()
      if (done) throw new Error(`The stream ended before ${event}.`)
      text += value
    }
  }
  try {
    await until("snapshot")
    expect(text).not.toContain("event: automations")
    await make(device)
    await until("automations")
  } finally {
    stop.abort()
  }
})

// Bug: a body with no declared length fills the memory of the hub, or a bad
// request answers 500.
test("a body that is too large or no JSON, and a limit that is no number, reach the hub", async () => {
  const post = async (body: ReadableStream | string) =>
    refusal(
      await fetch(`http://127.0.0.1:${server.port}/v1/automations`, {
        method: "POST",
        headers: {
          authorization: device.authorization,
          "content-type": "application/json",
        },
        body,
      }),
    )
  const large = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(70 * 1024).fill(32))
      controller.close()
    },
  })
  expect(await post(large)).toEqual([413, "payload_too_large"])
  expect(await post("{")).toEqual([400, "bad_request"])
  const { id } = await make(device)
  expect(
    await refusal(await send(device, "GET", `/${id}/runs?limit=ten`)),
  ).toEqual([400, "bad_request"])
})
