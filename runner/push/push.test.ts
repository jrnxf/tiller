// The push of a runner (no server spec 5.6): a real runner with a fake driver,
// its door, and phones that pair through it. Only the call to the push
// service is a fake: it notes each payload, and answers as the test says.
import {
  alertAnswerSchema,
  PROTOCOL_VERSION,
  pushStateSchema,
  REMINDER_EVENT,
  reminderAlertSchema,
  runnerPairingSchema,
} from "@jrnxf/tiller/chat/protocol"
import { Database } from "bun:sqlite"
import { afterEach, expect, test } from "bun:test"
import { createECDH, randomBytes } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { generateVAPIDKeys } from "web-push"

import { sendPush } from "../../shared/notify/web-push"
import { startRunner } from "../core/core"
import { makeFakeDriver, stoppedResult, type FakeDriver } from "../drivers/fake"
import { startServer } from "../server/server"
import { STORE_FILE } from "../store/store"
import { UnknownProvider } from "../thread/host"
import { isPublicAddress, isPushEndpoint, makePushAgent } from "./address"
import { startPush } from "./push"

import type {
  PushOutcome,
  PushTarget,
  VapidDetails,
} from "../../shared/notify/web-push"
import type { AutomationNews } from "../clock/clock"
import type { ApprovalAsk } from "../queue/types"

const ORIGIN = "https://tiller.example.com"

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

async function waitFor(
  check: () => boolean | Promise<boolean>,
  what: string,
): Promise<void> {
  const deadline = Date.now() + 10_000
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`)
    await Bun.sleep(5)
  }
}

/** The approval of a tool, whose name the push shows. */
const ask = (toolName: string): ApprovalAsk => ({
  step: null,
  toolName,
  toolUseId: `use-${toolName}`,
  input: {},
  reason: null,
  question: "Run it?",
  effect: "Runs a command.",
  fields: [],
  body: null,
  calls: 1,
})

/** The keys that a browser makes for a subscription. */
function browserKeys() {
  const curve = createECDH("prime256v1")
  curve.generateKeys()
  return {
    p256dh: curve.getPublicKey().toString("base64url"),
    auth: randomBytes(16).toString("base64url"),
  }
}

function freePort(): number {
  const probe = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(),
  })
  const { port } = probe
  void probe.stop(true)
  if (port === undefined) throw new Error("No free port.")
  return port
}

/**
 * One data folder. Each message to a thread asks to run a tool of its text.
 * `claimMs`: how long a window has to answer before the phone gets the push.
 */
async function setup(lookMs = 50, claimMs = 200) {
  const folder = mkdtempSync(join(tmpdir(), "runner-push-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  const port = freePort()
  /** Each send, as `<name of the phone>: <title>, <body>`. */
  const sent: string[] = []
  const pages: string[] = []
  /** The public key that signed each send. */
  const signed: string[] = []
  /** What the push service answers to each phone that is not here: sent. */
  const answers = new Map<string, PushOutcome | Promise<never>>()
  /** True: the next start of the runner finds no agent. */
  const agent = { gone: false }
  const drivers = new Map<string, FakeDriver>()
  /** How far the clock of the push is ahead, in ms. */
  const clock = { ahead: 0 }

  const send = (target: PushTarget, payload: string, vapid: VapidDetails) => {
    const phone = target.endpoint.split("/").pop() ?? ""
    const { notification } = JSON.parse(payload) as {
      notification: { title: string; body: string; navigate: string }
    }
    sent.push(`${phone}: ${notification.body}`)
    pages.push(notification.navigate)
    signed.push(vapid.publicKey)
    const answer = answers.get(phone) ?? { state: "sent" }
    return Promise.resolve<PushOutcome>(answer)
  }

  const open = async () => {
    const core = startRunner({
      folder,
      makeDriver: ({ thread, provider, sink }) => {
        if (agent.gone) throw new UnknownProvider(provider)
        const driver = makeFakeDriver({
          sink,
          script: ({ text }) => ({
            steps:
              text === "idle" || text.includes("fail")
                ? []
                : text === "hold" || text === "break"
                  ? [
                      {
                        kind: "event",
                        event: { type: "step.start", step: 1, kind: "text" },
                      },
                      { kind: "hold" },
                    ]
                  : [{ kind: "approval", request: ask(text) }],
            result: /fail|break/.test(text)
              ? { ...stoppedResult, status: "error", subtype: "broken" }
              : { ...stoppedResult, status: "success", subtype: "success" },
          }),
        })
        drivers.set(thread, driver)
        return driver
      },
      keepAwake: { setTurns() {}, stop() {} },
    })
    const server = startServer({
      folder,
      core,
      name: "test mac",
      push: {
        lookMs,
        claimMs,
        retryMs: [300, 300, 300, 300],
        send,
        now: () => Date.now() + clock.ahead,
      },
    })
    await core.ready
    return { core, server }
  }
  let live = await open()
  const close = async () => {
    await live.server.stop()
    await live.core.stop()
  }
  cleanups.push(close)

  const headers = {
    "Protocol-Version": String(PROTOCOL_VERSION),
    "content-type": "application/json",
  }
  const socket = (method: string, path: string, body?: unknown) =>
    fetch(`http://runner${path}`, {
      method,
      headers,
      body: JSON.stringify(body),
      unix: live.server.path,
    } as RequestInit)
  await socket("PATCH", "/v1/door", { on: true, port, origin: ORIGIN })

  return {
    folder,
    send,
    sent,
    pages,
    signed,
    socket,
    answers,
    agent,
    drivers,
    clock,
    core: () => live.core,
    /** `between` changes the store while no runner has it. */
    async restart(between?: (store: Database) => void) {
      await close()
      if (between !== undefined) {
        const store = new Database(join(folder, STORE_FILE))
        between(store)
        store.close()
      }
      live = await open()
    },
    /** Starts a thread that asks to run `tool`. */
    async thread(tool: string): Promise<string> {
      const thread = crypto.randomUUID()
      await live.core.command({
        id: crypto.randomUUID(),
        thread,
        type: "thread.create",
        runner: "mac-1",
        place: {},
        provider: "fake",
        model: "m",
        permissionMode: "default",
        message: { id: crypto.randomUUID(), text: tool },
      })
      return thread
    },
    /**
     * Pairs a phone that turns its notifications on. `home`: its page comes
     * from another machine, so it has a bearer and no cookie.
     */
    async phone(name: string, home?: string) {
      const made = await socket("POST", "/v1/pairings", {})
      const { code } = runnerPairingSchema.parse(await made.json())
      const call = (
        method: string,
        path: string,
        body?: unknown,
        credential: Record<string, string> = {},
      ) =>
        fetch(`http://127.0.0.1:${port}${path}`, {
          method,
          headers: {
            ...headers,
            host: "tiller.example.com",
            origin: home ?? ORIGIN,
            ...credential,
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        })
      const paired = await call("POST", "/v1/pair/redeem", {
        code,
        kind: "device",
        client: "browser",
        name,
      })
      const { id, credential } = (await paired.json()) as {
        id: string
        credential?: string
      }
      const cookie = paired.headers.get("set-cookie")?.split(";")[0] ?? ""
      const mine: Record<string, string> =
        credential === undefined
          ? { cookie }
          : { authorization: `Bearer ${credential}` }
      const push = (method: string, path = "", body?: unknown) =>
        call(method, `/v1/push${path}`, body, mine)
      const read = async () =>
        pushStateSchema.parse(await (await push("GET")).json())
      const subscription = {
        publicKey: (await read()).publicKey,
        endpoint: `https://push.example.com/${name}`,
        keys: browserKeys(),
      }
      expect((await push("PUT", "", subscription)).status).toBe(200)
      return {
        id,
        push,
        subscription,
        state: read,
      }
    },
  }
}

// "I get two alerts for one question after the runner restarts." A failed turn
// takes the place of the question: a stop of the fake closes its question.
test("one fact sends one alert, also after a restart", async () => {
  const h = await setup()
  await h.phone("phone")
  const first = await h.thread("fail")
  await waitFor(() => h.sent.length > 0, "the first push")
  expect(h.pages).toEqual([`${ORIGIN}/threads/${first}`])

  await h.restart()
  expect(h.core().thread(first)).toMatchObject({
    needsYou: true,
    state: "failed",
  })
  // A write that is no new fact.
  h.core().markSeen(first, 1)
  await h.thread("Edit")
  await waitFor(() => h.sent.length > 1, "the push of the second thread")
  expect(h.pages.filter((page) => page.endsWith(first))).toHaveLength(1)
  expect(h.sent).toHaveLength(2)
})

// "The runner restarted while my laptop had no network, and the laptop never
// heard of the failed thread", and "my phone heard of it two times".
test("a push that waits for its next try outlives a restart", async () => {
  const h = await setup()
  await h.phone("phone")
  await h.phone("laptop")
  h.sent.length = 0
  h.answers.set("laptop", { state: "failed", message: "503", again: true })
  await h.thread("fail")
  await waitFor(() => h.sent.length > 1, "the first tries")

  await h.restart()
  h.sent.length = 0
  h.answers.delete("laptop")
  await waitFor(() => h.sent.length > 0, "the next try")
  await Bun.sleep(400)
  expect(h.sent).toEqual(["laptop: Failed"])
})

// "I came back to my computer and read the question, and then my phone buzzed
// for it." The first try had no network.
test("a push that waits for its next try stops when the owner reads the thread", async () => {
  const h = await setup()
  await h.phone("phone")
  h.answers.set("phone", { state: "failed", message: "offline", again: true })
  const read = await h.thread("Read")
  await waitFor(() => h.sent.length > 0, "the first try")
  h.core().markSeen(read, h.core().thread(read)?.seq ?? 0)
  h.answers.delete("phone")
  h.sent.length = 0
  await Bun.sleep(600)
  expect(h.sent).toEqual([])
})

// "The runner failed under a thread while I was away, and my phone never said
// so." The store refuses each new entry, so the failure has none, and the
// first try had no network. The owner saw no part of the turn after their
// own message.
test("a push for a thread that a fault stopped goes on to its next try", async () => {
  const h = await setup()
  await h.phone("phone")
  const thread = await h.thread("hold")
  await waitFor(() => (h.core().thread(thread)?.seq ?? 0) > 2, "the text")

  h.answers.set("phone", { state: "failed", message: "offline", again: true })
  await h.restart((store) =>
    store.exec(
      "CREATE TRIGGER crash BEFORE INSERT ON entries BEGIN SELECT RAISE(ABORT, 'crash'); END",
    ),
  )
  await waitFor(() => h.sent.length > 0, "the first try")
  h.answers.delete("phone")
  await waitFor(() => h.sent.length > 1, "the next try")
  expect(h.sent).toEqual(["phone: Failed", "phone: Failed"])
})

// "My daily report did not start for three days, and my phone said nothing."
test("a run that cannot start pushes, also when its thread failed before", async () => {
  const h = await setup()
  await h.phone("phone")
  const made = await h.core().clock.api.create({
    kind: "run",
    name: "Morning report",
    prompt: "fail",
    madeBy: { kind: "page" },
    runner: h.core().id,
    provider: "claude",
    model: "claude-haiku-5-5",
    result: "continue",
    trigger: {
      kind: "time",
      rule: { type: "cron", cron: "0 9 1 1 *", timeZone: "UTC" },
    },
  })
  if (!made.ok) throw new Error(made.message)
  const { id } = made.value
  const failed = async (runs: number) => {
    await h.core().clock.api.runNow(id)
    await waitFor(async () => {
      const history = await h.core().clock.api.history(id)
      return (
        history.ok &&
        history.value.runs.filter(({ outcome }) => outcome === "failed")
          .length === runs
      )
    }, `the end of run ${runs}`)
    await waitFor(() => h.sent.length > 0, `the push of run ${runs}`)
  }
  // The thread tells the failed turn, and the automation does not repeat it.
  await failed(1)
  expect(h.sent).toEqual(["phone: Failed"])

  h.agent.gone = true
  await h.restart()
  h.sent.length = 0
  await failed(2)
  expect(h.sent).toEqual(["phone: Failed"])
})

// "My phone shows one reminder again and again while my laptop is away."
test("a reminder that comes again goes only to the device that missed it", async () => {
  const h = await setup()
  await h.phone("phone")
  await h.phone("laptop")
  let tell: ((news: AutomationNews) => unknown) | undefined
  const push = startPush({
    folder: h.folder,
    name: "test mac",
    core: {
      ...h.core(),
      clock: {
        ...h.core().clock,
        onNews(listener) {
          tell = listener
          return () => undefined
        },
      },
    },
    isOn: () => true,
    origin: () => ORIGIN,
    send: h.send,
  })
  cleanups.push(() => push.stop())
  const reminder = () =>
    tell?.({
      kind: "reminder",
      automation: "a",
      run: "run-1",
      thread: null,
      over: false,
      push: { title: "Reminder", body: "Call the bank", url: "/" },
      bodyAtFire: "Call the bank",
    })

  h.answers.set("laptop", { state: "failed", message: "503", again: true })
  expect(await reminder()).toBe("again")
  h.sent.length = 0
  h.answers.delete("laptop")
  await reminder()
  await reminder()
  expect(h.sent).toEqual(["laptop: Call the bank"])
})

/**
 * A window of the Mac app on `machine`, that reads its stream of reminders.
 * `says` gives what became of each alert that the window may show.
 */
async function appWindow(
  h: Awaited<ReturnType<typeof setup>>,
  machine: string,
  says: () => object | null = () => ({ state: "shown", front: false }),
) {
  const shown: string[] = []
  const response = await h.socket("GET", `/v1/alerts/events?machine=${machine}`)
  const take = async (data: string) => {
    const { run, body } = reminderAlertSchema.parse(JSON.parse(data))
    const report = async (said: object) =>
      alertAnswerSchema.parse(
        await (
          await h.socket("POST", `/v1/alerts/${run}`, { machine, ...said })
        ).json(),
      )
    if (!(await report({ state: "claim" })).show) return
    shown.push(body)
    const said = says()
    if (said !== null) await report(said)
  }
  const read = async () => {
    if (response.body === null) return
    let text = ""
    for await (const part of response.body.pipeThrough(
      new TextDecoderStream(),
    )) {
      const blocks = (text + part).split("\n\n")
      text = blocks.pop() ?? ""
      for (const block of blocks) {
        if (block.includes(`event: ${REMINDER_EVENT}\n`)) {
          await take(block.replace(/^[^]*data: /, ""))
        }
      }
    }
  }
  // The stop of the runner cuts the stream.
  void read().catch(() => undefined)
  return shown
}

/** Makes a reminder that is due now. Gives the read of its outcome. */
async function dueReminder(
  h: Awaited<ReturnType<typeof setup>>,
  thread?: string,
) {
  const { api } = h.core().clock
  const made = await api.create({
    kind: "reminder",
    name: "Bank",
    prompt: "Call the bank",
    madeBy: { kind: "page" },
    ...(thread === undefined ? {} : { line: { thread, runner: h.core().id } }),
    trigger: {
      kind: "time",
      rule: { type: "cron", cron: "0 9 1 1 *", timeZone: "UTC" },
    },
  })
  if (!made.ok) throw new Error(made.message)
  await api.runNow(made.value.id)
  return async () => {
    const history = await h.core().clock.api.history(made.value.id)
    return history.ok ? history.value.runs[0]?.outcome : null
  }
}

/** The pushes that went out, read once a reminder had the time to send one. */
const ended = async (h: Awaited<ReturnType<typeof setup>>) => {
  await Bun.sleep(300)
  return h.sent
}

// "The Mac app was open, I have no phone, and my reminder came to nobody", and
// "my Mac showed one reminder two times".
test("a reminder shows once on a computer with two windows", async () => {
  const h = await setup()
  const shown = [
    await appWindow(h, "mac"),
    await appWindow(h, "mac"),
    await appWindow(h, "laptop"),
  ]
  const outcome = await dueReminder(h)
  await waitFor(() => shown.flat().length === 2, "the alert on each computer")
  expect(await ended(h)).toEqual([])
  expect(shown[0]?.length === 1 ? shown[1] : shown[0]).toEqual([])
  expect(await outcome()).toBe("ran")
})

// "I read the reminder on my Mac, and then my phone buzzed for it too."
test("a phone gets a reminder unless the owner has the app in front", async () => {
  const h = await setup()
  await h.phone("phone")
  h.sent.length = 0
  let front = true
  const shown = await appWindow(h, "mac", () => ({ state: "shown", front }))
  await dueReminder(h)
  await waitFor(() => shown.length === 1, "the first alert")
  expect(await ended(h)).toEqual([])
  front = false
  const { api } = h.core().clock
  const list = await api.list()
  await api.runNow(list.ok ? (list.value[0]?.id ?? "") : "")
  await waitFor(() => h.sent.length === 1, "the push")
  // The push can go out before the stream of the window gives the alert.
  await waitFor(() => shown.length === 2, "the second alert")
})

// "I left the Mac, a reminder came a minute later, and my phone never got it",
// and "my phone buzzed for the one that I read at my Mac, or deleted". A Mac
// counts its owner as there for 2 minutes with no input.
test("a reminder waits while an owner in front makes no input, then goes once", async () => {
  // The windows answer here. On a slow machine 200ms is not enough for that.
  const h = await setup(50, 10_000)
  await h.phone("phone")
  h.sent.length = 0
  const windows = async (ms: number) => {
    const says = () => ({ state: "shown", front: true, quiet: { ms } })
    await appWindow(h, "mac", says)
    await appWindow(h, "laptop", says)
  }
  const waits = (count: number) =>
    waitFor(() => h.core().push.retries().length === count, "the waits")
  /** A reminder that waits, with what a computer then says of its owner. */
  const due = async (thread?: string) => {
    const outcome = await dueReminder(h, thread)
    await waits(1)
    const fact = h.core().push.retries()[0]?.fact
    const run = fact && "reminder" in fact ? fact.reminder : ""
    const say = (machine: string, state: "seen" | "away") =>
      h.socket("POST", `/v1/alerts/${run}`, { machine, state })
    return { outcome, say }
  }

  await windows(60_000)
  await due()
  expect(h.sent).toEqual([])
  // The wait ends while the runner is down. A short real wait could end before
  // the check above on a slow machine.
  h.clock.ahead = 120_000
  await h.restart()
  await waitFor(() => h.sent.length > 0, "the push after the restart")
  expect(await ended(h)).toEqual(["phone: Call the bank"])
  h.sent.length = 0
  h.clock.ahead = 0

  await windows(60_000)
  const back = await due()
  await back.say("laptop", "seen")
  await waits(0)

  const deleted = await due()
  const { api } = h.core().clock
  const list = await api.list()
  for (const { id } of list.ok ? list.value : []) await api.remove(id)
  await deleted.say("mac", "away")
  await deleted.say("laptop", "away")
  await waits(0)

  // The runner settles the thread with the time of the line of the reminder.
  const thread = await h.thread("idle")
  const summary = () => h.core().thread(thread)
  await waitFor(() => summary()?.state === "idle", "the end of the turn")
  const seq = summary()?.seq ?? 0
  const settled = await due(thread)
  await waitFor(() => (summary()?.seq ?? 0) > seq, "the line")
  await settleByItself(h, thread)
  await settled.say("mac", "away")
  await settled.say("laptop", "away")
  await waitFor(() => h.sent.length > 0, "the push of the settled thread")
  expect(h.sent.splice(0)).toEqual(["phone: Call the bank"])

  const locked = await due()
  await locked.say("mac", "away")
  await waits(1)
  expect(await ended(h)).toEqual([])
  await locked.say("laptop", "away")
  await waitFor(() => h.sent.length > 0, "the push of the locked computers")
  expect(await ended(h)).toEqual(["phone: Call the bank"])
  expect(await locked.outcome()).toBe("ran")
})

// "The runner restarted while the late push of my reminder went out, and my
// phone never got it."
test("a reminder that waited for the owner comes again until the phone has it", async () => {
  const h = await setup()
  await h.phone("phone")
  h.sent.length = 0
  await appWindow(h, "mac", () => ({
    state: "shown",
    front: true,
    quiet: { ms: 200 },
  }))
  // The push service takes the call and gives no answer.
  h.answers.set("phone", new Promise<never>(() => undefined))
  await dueReminder(h)
  await waitFor(() => h.sent.length === 1, "the push that gets no answer")
  h.answers.delete("phone")
  // It fired 2m ago now. A push that waited keeps the words of its due time.
  await h.restart((store) =>
    store.exec(`UPDATE automations SET updated_at = updated_at - 120000;
      UPDATE automation_runs
      SET due_at = due_at - 120000, started_at = started_at - 120000`),
  )
  await waitFor(() => h.sent.length === 2, "the push after the restart")
  h.core().clock.tellAgain()
  expect(await ended(h)).toEqual([
    "phone: Call the bank",
    "phone: Call the bank",
  ])
})

// "macOS blocks the alerts of tiller, and the history says that my reminder
// was sent." Then the owner allows them.
test("a reminder that the system refused reached nobody, until it shows", async () => {
  const h = await setup()
  const blocked = await appWindow(h, "mac", () => ({ state: "failed" }))
  const outcome = await dueReminder(h)
  await waitFor(async () => (await outcome()) === "failed", "the failure")
  expect(blocked).toHaveLength(1)
  expect(h.core().clock.reaches()).toBe(false)

  // The runner stops while the alert shows, so it hears no end of it.
  await h.restart()
  const lost = await appWindow(h, "mac", () => null)
  await waitFor(() => lost.length === 1, "the alert")
  await h.restart()
  expect(await outcome()).toBe("failed")
  await appWindow(h, "mac")
  await waitFor(async () => (await outcome()) === "ran", "the end of it")
})

// "My computer was offline, and the history said that my reminder was sent."
test("a reminder is not sent while its only push waits for the network", async () => {
  const h = await setup()
  const phone = await h.phone("phone")
  await h.phone("laptop")
  const offline = { state: "failed", message: "offline", again: true } as const
  h.answers.set("phone", offline)
  h.answers.set("laptop", offline)
  const outcome = await dueReminder(h)
  await waitFor(async () => (await outcome()) === "failed", "the failure")

  // One of the two is enough for "sent", and the other one still gets it.
  h.answers.delete("phone")
  h.core().clock.tellAgain()
  await waitFor(async () => (await outcome()) === "ran", "the first push")
  // The phone had it, also when it then turns its notifications off.
  expect((await phone.push("DELETE")).ok).toBe(true)
  h.sent.length = 0
  h.core().clock.tellAgain()
  await waitFor(() => h.sent.length > 0, "a try with no phone")
  await ended(h)
  expect(await outcome()).toBe("ran")
  h.sent.length = 0
  h.answers.delete("laptop")
  h.core().clock.tellAgain()
  await waitFor(() => h.sent.length > 0, "the second push")
  expect(await ended(h)).toEqual(["laptop: Call the bank"])
})

// "I turned the notifications of my phone on again, and the reminder that
// waited for me never came."
test("a phone that turns its notifications on again gets the reminder that waits", async () => {
  const h = await setup()
  const phone = await h.phone("phone")
  h.sent.length = 0
  h.answers.set("phone", { state: "gone", status: 410 })
  h.clock.ahead = 120_000
  const outcome = await dueReminder(h)
  await waitFor(async () => (await outcome()) === "failed", "the failure")
  // With no subscription, no try goes out.
  h.core().clock.tellAgain()
  expect(await ended(h)).toHaveLength(1)

  h.answers.delete("phone")
  await phone.push("PUT", "", phone.subscription)
  h.core().clock.tellAgain()
  await waitFor(async () => (await outcome()) === "ran", "the push")
  expect(h.sent).toHaveLength(2)
})

// "The runner keeps sending to a phone that removed the app."
test("a phone that removed the app gets no more pushes", async () => {
  const h = await setup()
  const gone = await h.phone("gone")
  await h.phone("kept")
  h.sent.length = 0
  h.answers.set("gone", { state: "gone", status: 410 })
  h.clock.ahead = 120_000
  await h.thread("Bash")
  await waitFor(() => h.sent.length === 2, "the first pushes")
  expect((await gone.state()).subscription).toBeNull()
  h.sent.length = 0
  await h.thread("Edit")
  await waitFor(() => h.sent.length > 0, "the second push")
  expect(h.sent).toEqual(["kept: Wants to run Edit"])
})

// "I turned my notifications on, and my phone stayed quiet." The push service
// of Chrome can answer 410 in the first seconds of a subscription.
test("a phone that just turned its notifications on loses them", async () => {
  const h = await setup()
  const phone = await h.phone("phone")
  h.answers.set("phone", { state: "gone", status: 410 })
  await h.thread("Bash")
  await waitFor(() => h.sent.length === 1, "the first try")
  h.answers.delete("phone")
  await waitFor(() => h.sent.length === 2, "the next try")
  expect((await phone.state()).subscription).not.toBeNull()
})

// The phone has one subscription, made with the key of its home. A push
// service takes no push of another key for it.
test("my second machine finished and my phone stayed quiet", async () => {
  const home = "https://home.example.com"
  const h = await setup()
  const keys = generateVAPIDKeys()
  const share = async (push = keys) =>
    (await (await h.socket("PUT", "/v1/home", { home, push })).json()) as object
  // It made a key of its own before, and no device uses it.
  await h.socket("GET", "/v1/push/keys")
  expect(await share()).toMatchObject({ push: "shared" })
  const phone = await h.phone("phone", home)
  // The phone sees with this that one subscription serves both.
  expect((await phone.state()).publicKey).toBe(keys.publicKey)

  await h.restart()
  const thread = await h.thread("fail")
  await waitFor(() => h.sent.length > 0, "the push")
  expect(h.signed).toEqual([keys.publicKey])
  // A tap opens the page of the home, which must find the machine.
  expect(h.pages).toEqual([`${home}/threads/${thread}?machine=${h.core().id}`])

  // Another Mac takes it: the phone of the first one must not go quiet.
  const other = generateVAPIDKeys()
  expect(await share(other)).toMatchObject({ push: "own" })
  expect((await phone.state()).publicKey).toBe(keys.publicKey)
  // With no subscription left, the machine can change its key.
  await phone.push("DELETE")
  expect(await share(other)).toMatchObject({ push: "shared" })
  // The page read the old key before, and its write comes after. No push would
  // reach this subscription, and it would hold the key of the machine for ever.
  const late = await phone.push("PUT", "", phone.subscription)
  expect([late.status, await late.json()]).toEqual([
    409,
    expect.objectContaining({ code: "key_changed" }),
  ])
  expect((await phone.state()).subscription).toBeNull()
  // A pair that is no pair would end each push with no word.
  const broken = { ...keys, privateKey: other.privateKey }
  const answer = await h.socket("PUT", "/v1/home", { push: broken })
  expect(answer.status).toBe(400)
  expect((await phone.state()).publicKey).toBe(other.publicKey)
})

// "I removed a machine, and it still sends notifications to my phone."
test("a machine that I removed keeps the key and the phone of its home", async () => {
  const home = "https://home.example.com"
  const h = await setup()
  const put = async (body: object) => {
    const answer = await h.socket("PUT", "/v1/home", body)
    return (await answer.json()) as object
  }
  const key = async () =>
    ((await (await h.socket("GET", "/v1/push/keys")).json()) as VapidDetails)
      .publicKey

  // It never took the key, because a device of its own uses another.
  const own = await h.phone("own")
  await put({ home })
  await h.phone("phone", home)
  const before = await key()
  const keys = generateVAPIDKeys()
  expect(await put({ home, push: keys })).toMatchObject({ push: "own" })
  expect(await put({ leave: true })).toMatchObject({ home: null })
  expect(await key()).toBe(before)
  h.sent.length = 0
  await h.thread("Bash")
  await waitFor(() => h.sent.length > 0, "the push of its own device")
  expect(h.sent).toEqual(["own: Wants to run Bash"])

  await own.push("DELETE")
  expect(await put({ home, push: keys })).toMatchObject({ push: "shared" })
  await h.phone("phone", home)
  await h.restart()
  await put({ leave: true })
  await h.restart()
  expect([keys.publicKey, before]).not.toContain(await key())
  expect(h.core().push.list()).toEqual([])
})

// "One device reads or removes the subscription of another", and "a phone that
// I removed still shows the titles of my threads".
test("a device reaches only its own subscription, and its removal ends it", async () => {
  const h = await setup()
  const mine = await h.phone("mine")
  const other = await h.phone("other")
  // A pairing that the owner did not start shows on each other device.
  expect(h.sent).toEqual([
    "mine: Not you? Remove it in Settings → Phone on your computer.",
  ])
  h.sent.length = 0

  expect((await other.state()).subscription?.endpoint).toBe(
    other.subscription.endpoint,
  )
  expect((await other.push("DELETE")).status).toBe(200)
  await other.push("PATCH", "", { threadEnds: true })
  const report = (runner: string) => ({ id: crypto.randomUUID(), runner })
  await other.push("POST", "/report", report(h.core().id))
  expect(await mine.state()).toMatchObject({
    subscription: {
      endpoint: mine.subscription.endpoint,
      threadEnds: false,
    },
    lastPushAt: null,
  })
  // Settings would say that the pushes of this machine come, while they fail.
  await mine.push("POST", "/report", report("another-machine"))
  expect((await mine.state()).lastPushAt).toBeNull()
  await mine.push("POST", "/report", report(h.core().id))
  expect((await mine.state()).lastPushAt).toBeNumber()

  await other.push("PUT", "", other.subscription)
  h.core().access.remove(mine.id)
  await h.thread("Bash")
  await waitFor(() => h.sent.length > 0, "the push")
  expect(h.sent).toEqual(["other: Wants to run Bash"])
})

/** A thread with a window on it, which then asks to run `tool`. */
async function openThread(
  h: Awaited<ReturnType<typeof setup>>,
  tool: string,
  before?: (thread: string) => Promise<unknown>,
) {
  const thread = await h.thread("idle")
  await waitFor(
    () => h.core().thread(thread)?.state === "idle",
    "the end of the first turn",
  )
  const follow = h.core().follow(thread, null)
  if (follow === null) throw new Error("No stream.")
  cleanups.push(() => follow.close())
  await before?.(thread)
  const first = h.core().thread(thread)?.lastResult?.turn
  await h.core().command({
    id: crypto.randomUUID(),
    thread,
    type: "message.send",
    draft: { id: crypto.randomUUID(), text: tool },
    how: "auto",
  })
  await waitFor(() => {
    const summary = h.core().thread(thread)
    const last = summary?.lastResult?.turn
    return summary?.needsYou === true || (last != null && last !== first)
  }, "the question or the end")
  return thread
}

/** Settles a thread as the runner does it, with the time of its last entry. */
async function settleByItself(
  h: Awaited<ReturnType<typeof setup>>,
  thread: string,
) {
  await h.core().command({
    id: crypto.randomUUID(),
    thread,
    type: "thread.settle",
    settled: true,
    at: h.core().thread(thread)?.lastAt ?? 0,
  })
}

// "I left tiller open on my desk, and my phone says nothing", and "my phone
// buzzes for what I read right now".
test("an open window holds the alert back only while the owner reads it", async () => {
  const h = await setup()
  await h.phone("phone")
  const read = await openThread(h, "Read")
  h.core().markSeen(read, h.core().thread(read)?.seq ?? 0)
  await Bun.sleep(200)
  await h.thread("Fence")
  await waitFor(() => h.sent.length > 0, "the push of another thread")
  expect(h.sent).toEqual(["phone: Wants to run Fence"])
  h.sent.length = 0

  await openThread(h, "Left")
  await waitFor(() => h.sent.length > 0, "the push of the open thread")
  expect(h.sent).toEqual(["phone: Wants to run Left"])

  // Bug: a turn fails, the card of its sub-agent comes in the hold, and the
  // phone never hears of the failure.
  const slow = await setup(1000)
  await slow.phone("phone")
  const failed = await slow.thread("break")
  const state = () => slow.core().thread(failed)?.state
  await waitFor(() => state() === "running", "the turn starts")
  const follow = slow.core().follow(failed, null)
  if (follow === null) throw new Error("No stream.")
  cleanups.push(() => follow.close())
  await slow.drivers.get(failed)?.held()
  slow.drivers.get(failed)?.release()
  await waitFor(() => state() === "failed", "the failure")
  await slow.drivers.get(failed)?.task("approval")
  await waitFor(() => state() === "waiting", "the card")
  expect(slow.sent).toEqual([])
  const { event } =
    slow
      .core()
      .log(failed)
      ?.findLast((entry) => entry.event.type === "approval") ?? {}
  await slow.core().command({
    id: crypto.randomUUID(),
    thread: failed,
    type: "approval.answer",
    approval: String((event as { id?: string } | undefined)?.id),
    answer: "approve",
  })
  await waitFor(() => slow.sent.length > 0, "the push of the failure")
  await Bun.sleep(200)
  expect(slow.sent).toEqual(["phone: Failed"])
})

// "I left the Mac, the open thread asked a minute later, and my phone never said
// so", "it never said so because the runner restarted, which also closed its
// question", and "my phone buzzed for what I read on my other computer".
test("an alert waits while an owner makes no input, then goes once", async () => {
  const h = await setup()
  const phone = await h.phone("phone")
  /** A window says that its owner makes no input. 0: they are away. */
  const quiet = async (thread: string, ms: number, window = "mac") => {
    const answer = await h.socket("PUT", `/v1/threads/${thread}/seen`, {
      seq: 1000,
      quiet: { window, ms },
    })
    expect(answer.status).toBe(200)
  }
  const waits = (count: number) =>
    waitFor(() => h.core().push.retries().length === count, "the waits")

  await openThread(h, "Told")
  await waitFor(() => h.sent.length === 1, "the push with no hold")
  await openThread(h, "fail", (thread) => quiet(thread, 60_000))
  await openThread(h, "Cut", (thread) => quiet(thread, 60_000))
  await waits(2)
  expect(h.sent.splice(0)).toEqual(["phone: Wants to run Told"])
  // The wait ends while the runner is down.
  h.clock.ahead = 120_000
  await h.restart()
  await waitFor(() => h.sent.length > 1, "the pushes of the threads left open")
  // The restart cancelled each card, and only one was told.
  expect(h.sent.splice(0).toSorted()).toEqual([
    "phone: Failed",
    "phone: The runner restarted while this turn waited for you.",
  ])
  h.clock.ahead = 0

  const read = await openThread(h, "Read", (thread) => quiet(thread, 60_000))
  await waits(1)
  h.core().markSeen(read, h.core().thread(read)?.seq ?? 0)
  await quiet(read, 0)
  await waits(0)

  // The owner put it away on the phone in the wait.
  for (const put of [
    { type: "thread.snooze", until: Date.now() + 3_600_000 },
    { type: "thread.settle", settled: true },
  ] as const) {
    const away = await openThread(h, "Away", (thread) => quiet(thread, 60_000))
    await waits(1)
    const id = crypto.randomUUID()
    await h.core().command({ id, thread: away, ...put })
    await quiet(away, 0)
    await waits(0)
  }

  // The runner settled it in the wait: its pull request had merged.
  const merged = await openThread(h, "idle", (thread) => {
    h.core().push.setThreadEnds(phone.id, Date.now())
    return quiet(thread, 60_000)
  })
  await waits(1)
  await settleByItself(h, merged)
  await quiet(merged, 0)
  await waitFor(() => h.sent.length > 0, "the push of the settled thread")
  expect(h.sent.splice(0)).toEqual(["phone: Done"])
  h.core().push.setThreadEnds(phone.id, null)

  const locked = await openThread(h, "Bash", async (thread) => {
    await quiet(thread, 60_000)
    await quiet(thread, 60_000, "other mac")
  })
  await waits(1)
  await quiet(locked, 0)
  await waits(1)
  await quiet(locked, 0, "other mac")
  await waitFor(() => h.sent.length > 0, "the push of the locked Mac")
  expect(h.sent.splice(0)).toEqual(["phone: Wants to run Bash"])

  // The clock of the machine goes back 1h in the wait.
  await openThread(h, "Clock", (thread) => quiet(thread, 2000))
  await waits(1)
  h.clock.ahead = -3_600_000
  await waitFor(() => h.sent.length > 0, "the push after the clock went back")
  expect(h.sent).toEqual(["phone: Wants to run Clock"])
})

// "A stolen phone makes the runner call my router."
test("a push goes to a public address only", async () => {
  for (const url of [
    "http://push.example.com/a",
    "https://push.example.com:8443/a",
    "https://user@push.example.com/a",
    "https://192.168.1.1/a",
    "https://2130706433/a",
    "https://[::1]/a",
    "https://localhost/a",
    "https://router.local/a",
  ]) {
    expect([url, isPushEndpoint(url)]).toEqual([url, false])
  }
  expect(isPushEndpoint("https://web.push.apple.com/abc")).toBe(true)
  for (const address of [
    "10.0.0.1",
    "100.100.1.1",
    "127.0.0.1",
    "169.254.169.254",
    "192.168.1.1",
    "::1",
    "::ffff:192.168.1.1",
    "64:ff9b::c0a8:101",
    "fd00::1",
    "fe80::1",
  ]) {
    expect([address, isPublicAddress(address)]).toEqual([address, false])
  }
  expect(isPublicAddress("17.57.144.1")).toBe(true)
  expect(isPublicAddress("2a03:2880::1")).toBe(true)

  // A name that leads to this machine: the address of the connection counts.
  let calls = 0
  const listener = createServer((socket) => {
    calls += 1
    socket.destroy()
  })
  await new Promise<void>((resolve) => {
    listener.listen(0, "127.0.0.1", resolve)
  })
  cleanups.push(() => void listener.close())
  const address = listener.address()
  const port = typeof address === "object" ? address?.port : undefined
  const outcome = await sendPush(
    { endpoint: `https://localhost:${port}/a`, keys: browserKeys() },
    "{}",
    {
      vapid: { ...generateVAPIDKeys(), subject: "https://example.com" },
      agent: makePushAgent(),
    },
  )
  expect(outcome).toMatchObject({ state: "failed", message: "PRIVATE_ADDRESS" })
  expect(calls).toBe(0)
})
