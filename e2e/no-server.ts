// One run of the whole product with no server (docs/specs/no-server/spec.md,
// section 6.2): one real runner with a scripted agent, its door, and a real
// Chromium that is paired with it. A push goes through the push service of
// Google. No hub and no PostgreSQL starts.
//
//   bun run no-server
//
// It needs the internet, Linux, and `xvfb-run`, `strace` and `xdotool` on the
// PATH, so it is no part of `bun preflight` or CI. It takes about 4m, because
// it waits for real due times. It prints one line for each check, and exits
// with 1 when one fails.
//
// What the checks read:
// - a push: the record that Chromium keeps of its service workers (the
//   Background Services panel of the developer tools). So no code of the
//   product says that a push came.
// - a tap: a real click of the mouse on the notification.
// - a turn: the log of the thread in the store, read while no runner has it.
// - a connection: each address that the runner and its children reach out to,
//   and each DNS answer that they got (strace), and the network log of
//   Chromium. An address passes only when a DNS answer gave it for a push host.
import { chromium, expect, type Page } from "@playwright/test"
import { Database } from "bun:sqlite"
import { readdirSync, readFileSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { isIPv6 } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { STORE_FILE } from "../runner/store/store"
import { PAGE_FROM_RUNNER, PAGE_SOURCE_META } from "../shared/page/source"
import { ensureBuild } from "./support/build"
import { startDoorRunner, textStep, type DoorRunner } from "./support/door"

import type {
  Automation,
  AutomationRun,
  Entry,
  ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"

const MINUTE = 60_000
const HOUR = 60 * MINUTE

/** The hosts that carry a push: the door of Google, and its line to Chromium. */
const PUSH_HOSTS =
  /^(fcm\.googleapis\.com|jmt17\.google\.com|(mobile-gtalk\.l|android\.l|mtalk|android\.clients)\.google\.com)$/
/** What this Chromium asks for by itself: secure DNS, and its autofill. */
const BROWSER_HOSTS =
  /^(chrome\.cloudflare-dns\.com|content-autofill\.googleapis\.com)$/
/** The socket of the name service cache. The C library asks for it first. */
const CACHE_SOCKET = "unix:/var/run/nscd/socket"
/** The names of the settings that a hub or a database has. */
const HUB_NAMES = /HUB|POSTGRES|DATABASE|^PG|^TILLER_(?!RUNNER_)|^AGENTS_/

// --- The report --------------------------------------------------------------

let step = 0
let failures = 0
let passes = 0

function begin(number: number, title: string) {
  step = number
  console.log(`\n${number}. ${title}`)
}

function check(what: string, ok: boolean, found: unknown = "") {
  if (ok) passes += 1
  else failures += 1
  const text = typeof found === "string" ? found : JSON.stringify(found)
  console.log(`   ${ok ? "pass" : "FAIL"}  ${what}${text && `: ${text}`}`)
}

/** Waits for a value that fits. After the time it gives the last one. */
async function until<T>(
  read: () => T | Promise<T>,
  fits: (value: T) => boolean,
  ms = 30_000,
): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const value = await read()
    if (fits(value) || Date.now() > end) return value
    await Bun.sleep(100)
  }
}

// --- The store ---------------------------------------------------------------

/** The messages and the turns of each thread, from the store itself. */
function countTurns(folder: string) {
  const store = new Database(join(folder, "data", STORE_FILE))
  try {
    const rows = store
      .query<{ thread: string; turn: string | null; body: string }, []>(
        "select thread, turn, body from entries order by thread, seq",
      )
      .all()
    const threads = new Map<
      string,
      { messages: string[]; turns: Set<string>; results: number }
    >()
    for (const { thread, turn, body } of rows) {
      const { event } = JSON.parse(body) as Entry
      const one = threads.get(thread) ?? {
        messages: [],
        turns: new Set<string>(),
        results: 0,
      }
      threads.set(thread, one)
      if (turn !== null) one.turns.add(turn)
      if (event.type === "user.message") {
        one.messages.push(String(event.text))
      }
      if (event.type === "result") one.results += 1
    }
    return {
      /** Each thread of the store, also one with no entry. */
      threads: store
        .query<{ id: string }, []>("select id from threads")
        .all()
        .map(({ id }) => id),
      of: (thread: string) => {
        const one = threads.get(thread)
        return {
          messages: one?.messages ?? [],
          turns: one?.turns.size ?? 0,
          results: one?.results ?? 0,
        }
      },
    }
  } finally {
    store.close()
  }
}

/**
 * After the last stop: the store holds the threads that the run made and no
 * other one, and each has one turn for each of its messages.
 */
function checkStore(folder: string, made: ReadonlyMap<string, string[]>) {
  const turns = countTurns(folder)
  check(
    `the store holds the ${made.size} threads of the run and no other one`,
    turns.threads.length === made.size &&
      turns.threads.every((thread) => made.has(thread)),
    `${turns.threads.length} threads`,
  )
  const found = [...made].map(([thread, messages]) => ({
    messages,
    ok:
      JSON.stringify(turns.of(thread)) ===
      JSON.stringify({
        messages,
        turns: messages.length,
        results: messages.length,
      }),
    has: turns.of(thread),
  }))
  check(
    "each message and each run made exactly one turn",
    found.every(({ ok }) => ok),
    found.map(({ has }) => has),
  )
}

/** Moves the stored next due time of an automation. No runner may run. */
function moveDue(folder: string, id: string, to: number) {
  const store = new Database(join(folder, "data", STORE_FILE))
  try {
    store.run("update automations set next_at = ? where id = ?", [to, id])
  } finally {
    store.close()
  }
}

// --- The connections ----------------------------------------------------------

/** Each process whose environment names the folder of the runner. */
function processesOf(folder: string) {
  return readdirSync("/proc")
    .filter((name) => /^\d+$/.test(name))
    .flatMap((pid) => {
      try {
        const env = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0")
        if (!env.includes(`TILLER_RUNNER_DATA=${join(folder, "data")}`)) {
          return []
        }
        const command = readFileSync(`/proc/${pid}/cmdline`, "utf8")
          .split("\0")
          .join(" ")
        return [{ command, names: env.map((line) => line.split("=")[0] ?? "") }]
      } catch {
        // It ended, or it is of another user.
        return []
      }
    })
}

/** One way to write an address, so that two of them compare. */
const plainAddress = (address: string) =>
  isIPv6(address)
    ? new URL(`http://[${address}]`).hostname.slice(1, -1)
    : address

/** The bytes of a string of `strace -xx`, which writes each one as `\xNN`. */
const bytesOf = (text: string) =>
  Buffer.from(text.replaceAll(String.raw`\x`, ""), "hex")

/**
 * A DNS message: the name of its question, and the addresses of its answer.
 * Null for bytes that are none.
 */
function readDns(bytes: Buffer) {
  // A header of 12 bytes, with one question, then the labels of the name.
  if (bytes.length < 17 || bytes.readUInt16BE(4) !== 1) return null
  const labels: string[] = []
  let at = 12
  while (at < bytes.length && (bytes[at] ?? 0) > 0) {
    const length = bytes[at] ?? 0
    labels.push(bytes.toString("latin1", at + 1, at + 1 + length))
    at += length + 1
  }
  const name = labels.join(".").toLowerCase()
  if (!/^[\w.-]+$/.test(name)) return null
  at += 5
  const addresses: string[] = []
  const answers = bytes.readUInt16BE(2) >= 0x80_00 ? bytes.readUInt16BE(6) : 0
  for (let left = answers; left > 0 && at < bytes.length; left -= 1) {
    // The name of an answer: labels, up to a zero or a pointer of 2 bytes.
    while ((bytes[at] ?? 0) > 0 && (bytes[at] ?? 0) < 0xc0) {
      at += (bytes[at] ?? 0) + 1
    }
    at += (bytes[at] ?? 0) === 0 ? 1 : 2
    if (at + 10 > bytes.length) break
    const type = bytes.readUInt16BE(at)
    const size = bytes.readUInt16BE(at + 8)
    const data = bytes.subarray(at + 10, at + 10 + size)
    at += 10 + size
    if (type === 1 && data.length === 4) addresses.push([...data].join("."))
    if (type === 28 && data.length === 16) {
      const groups = data.toString("hex").match(/.{4}/g) ?? []
      addresses.push(plainAddress(groups.join(":")))
    }
  }
  return { name, addresses }
}

type Target = { address: string; port: number } | { other: string }

const wordsOf = (target: Target) =>
  "other" in target ? target.other : `${target.address} port ${target.port}`

/**
 * What the trace of the runner says: each target of a `connect` or of a send
 * with an address, the names that it asked for, and the answers.
 */
function readTrace(text: string) {
  const targets = new Map<string, Target>()
  const names = new Set<string>()
  /** The names that a DNS answer gave an address for. */
  const answers = new Map<string, Set<string>>()
  const add = (target: Target) => targets.set(wordsOf(target), target)
  for (const line of text.split("\n")) {
    const received = /\brecv(from|msg|mmsg)\b/.test(line)
    if (!received) {
      const ip =
        /sa_family=AF_INET6?, sin6?_port=htons\((\d+)\).*?(?:inet_addr\(|inet_pton\(AF_INET6, )"([^"]+)"/.exec(
          line,
        )
      const unix = /sa_family=AF_UNIX, sun_path=@?"([^"]*)"/.exec(line)
      if (ip) {
        add({
          address: plainAddress(bytesOf(ip[2] ?? "").toString()),
          port: Number(ip[1]),
        })
      } else if (unix) {
        add({ other: `unix:${bytesOf(unix[1] ?? "").toString()}` })
      } else if (line.includes("connect(") && !line.includes("AF_UNSPEC")) {
        // AF_UNSPEC only ends the use of an address. The rest is unknown.
        add({ other: line.slice(0, 200) })
      }
    }
    for (const [, hex = ""] of line.matchAll(/"((?:\\x[0-9a-f]{2})+)"/g)) {
      const message = readDns(bytesOf(hex))
      if (message === null) continue
      if (!received) names.add(message.name)
      for (const address of message.addresses) {
        const known = answers.get(address) ?? new Set()
        answers.set(address, known.add(message.name))
      }
    }
  }
  return { targets: [...targets.values()], names: [...names], answers }
}

/** The DNS servers of this machine. */
const resolvers = () =>
  new Set(
    [
      ...readFileSync("/etc/resolv.conf", "utf8").matchAll(
        /^\s*nameserver\s+(\S+)/gm,
      ),
    ].map(([, address = ""]) => plainAddress(address)),
  )

/**
 * Each URL that Chromium asked for, from its own network log. The log has one
 * event on each line. Only the last line can be cut, at the end of Chromium.
 */
function readNetLog(file: string): URL[] {
  const [head = "", ...lines] = readFileSync(file, "utf8").trimEnd().split("\n")
  const { constants } = JSON.parse(`${head.replace(/,$/, "")}}`) as {
    constants: { logEventTypes: Record<string, number> }
  }
  const start = constants.logEventTypes.URL_REQUEST_START_JOB
  return lines.flatMap((line, index) => {
    if (!line.startsWith("{")) return []
    try {
      const { type, params } = JSON.parse(line.replace(/\]?,$/, "")) as {
        type: number
        params?: { url?: string }
      }
      return type === start && /^(http|ws)s?:/.test(params?.url ?? "")
        ? [new URL(params?.url ?? "")]
        : []
    } catch (error) {
      if (index === lines.length - 1) return []
      throw error
    }
  })
}

// --- The browser --------------------------------------------------------------

type Push = { title: string; body: string; navigate: string }

/** The record that Chromium keeps of the pushes and the notifications. */
async function watchPushes(page: Page) {
  const cdp = await page.context().newCDPSession(page)
  const events: { name: string; data: Record<string, string> }[] = []
  cdp.on("BackgroundService.backgroundServiceEventReceived", (event) => {
    const { eventName, eventMetadata } = event.backgroundServiceEvent
    events.push({
      name: eventName,
      data: Object.fromEntries(
        eventMetadata.map(({ key, value }) => [key, value]),
      ),
    })
  })
  for (const service of ["pushMessaging", "notifications"] as const) {
    await cdp.send("BackgroundService.setRecording", {
      shouldRecord: true,
      service,
    })
    await cdp.send("BackgroundService.startObserving", { service })
  }
  const named = (name: string) => events.filter((event) => event.name === name)
  return {
    /** The pushes that the service worker got. */
    came: () =>
      named("Push event dispatched").map(
        ({ data }) =>
          (JSON.parse(data.Payload ?? "{}") as { notification: Push })
            .notification,
      ),
    shown: () =>
      named("Notification displayed").map(
        ({ data }) => `${data.Title}: ${data.Body}`,
      ),
    clicks: () => named("Notification clicked").length,
  }
}

type Pushes = Awaited<ReturnType<typeof watchPushes>>

/** A push arrives, its notification shows, and a tap opens its page. */
async function checkPush(
  page: Page,
  pushes: Pushes,
  { body, opens }: { body: string; opens: string },
) {
  const came = await until(
    () =>
      pushes
        .came()
        .find(
          (push) =>
            push.body === body && new URL(push.navigate).pathname === opens,
        ),
    (push) => push !== undefined,
    60_000,
  )
  check("the service worker got the push", came !== undefined, came ?? "none")
  if (came === undefined) return
  const shown = await until(pushes.shown, (list) =>
    list.includes(`${came.title}: ${body}`),
  )
  check(
    "the notification showed",
    shown.includes(`${came.title}: ${body}`),
    shown.at(-1),
  )
  // The notification slides in at the bottom right of the screen.
  await Bun.sleep(1_000)
  const clicks = pushes.clicks()
  await Bun.$`xdotool mousemove 1080 750 click 1`.quiet()
  await until(pushes.clicks, (count) => count > clicks, 5_000)
  check("Chromium recorded a tap on it", pushes.clicks() === clicks + 1)
  const path = await until(
    () => new URL(page.url()).pathname,
    (now) => now === opens,
    10_000,
  )
  check("the tap opened the right page", path === opens, path)
}

/**
 * Waits until the runner knows that the owner saw the end of a thread. A page
 * that leaves before that gets a push of the thread, and its notification can
 * lie over the one that a check taps.
 */
async function untilSeen(runner: DoorRunner, thread: string) {
  const read = async () => {
    const { threads } = (await runner.request("GET", "/v1/threads")) as {
      threads: ThreadSummary[]
    }
    return threads.find(({ id }) => id === thread)
  }
  const summary = await until(
    read,
    (one) => one !== undefined && (one.seenSeq ?? 0) >= one.seq,
  )
  if (summary === undefined || (summary.seenSeq ?? 0) < summary.seq) {
    throw new Error("The page did not tell the runner that it was seen.")
  }
}

/** A write of the page at the door, with the cookie of its pairing. */
function atDoor<T>(page: Page, path: string, body?: unknown): Promise<T> {
  return page.evaluate(
    async ([url, json]) => {
      const answer = await fetch(url, {
        method: json === null ? "GET" : "POST",
        headers: {
          "content-type": "application/json",
          "protocol-version": "2",
        },
        body: json,
      })
      if (!answer.ok) throw new Error(`${url}: ${await answer.text()}`)
      return answer.json()
    },
    [path, body === undefined ? null : JSON.stringify(body)] as const,
  ) as Promise<T>
}

// --- The automations ----------------------------------------------------------

/** The next full minute that is at least 10s away. */
const nextMinute = () => Math.ceil((Date.now() + 10_000) / MINUTE) * MINUTE

const once = (at: number) => ({
  kind: "time",
  rule: {
    type: "once",
    at: new Date(at).toISOString().slice(0, 16),
    timeZone: "UTC",
  },
})
const cron = (rule: string) => ({
  kind: "time",
  rule: { type: "cron", cron: rule, timeZone: "UTC" },
})

function makeAutomation(
  page: Page,
  machine: string,
  name: string,
  trigger: unknown,
) {
  return atDoor<Automation>(page, "/v1/automations", {
    kind: "run",
    name,
    prompt: `Write the ${name.toLowerCase()}`,
    madeBy: { kind: "page" },
    runner: machine,
    provider: "claude",
    model: "opus",
    result: "new_thread",
    quiet: false,
    trigger,
  })
}

const outcomes = (runs: readonly AutomationRun[]) =>
  runs.map(
    ({ outcome, reason, count, lateMs }) =>
      `${outcome}${reason === null ? "" : ` (${reason})`} x${count}${
        lateMs === null ? "" : `, ${Math.round(lateMs / MINUTE)}m late`
      }`,
  )

// --- The run -------------------------------------------------------------------

const reply = "The login form keeps the whole password now."

/** A run was made, and each one has its outcome. */
const ended = (runs: AutomationRun[]) =>
  runs.length > 0 && runs.every((one) => one.outcome !== null)

async function run(runner: DoorRunner, browser: string) {
  const context = await chromium.launchPersistentContext(browser, {
    // Chromium takes a push only with a head.
    headless: false,
    ignoreHTTPSErrors: true,
    viewport: null,
    args: [
      "--ignore-certificate-errors",
      "--window-position=0,0",
      "--window-size=900,700",
      `--log-net-log=${join(browser, "net.json")}`,
    ],
  })
  try {
    await context.grantPermissions(["notifications"], { origin: runner.url })
    const page = context.pages()[0] ?? (await context.newPage())
    const pushes = await watchPushes(page)
    const view = page.locator('[data-slot="thread-view"]')
    const state = page.locator('[data-slot="thread-state"]')

    begin(2, "The door, and a browser that pairs with the link")
    await page.goto(await runner.pair())
    await expect(page).toHaveURL(`${runner.url}/`)
    const { id: machine } = await atDoor<{ id: string }>(page, "/v1/info")
    check("the paired page reads the machine at the door", machine !== "")
    await page.goto(`${runner.url}/?settings=notifications`)
    for (const name of ["push", "push-thread-end"]) {
      const toggle = page.locator(`[data-setting="${name}"] [role="switch"]`)
      await toggle.click()
      // The first one waits for the push service of Google.
      await expect(toggle).toHaveAttribute("aria-checked", "true", {
        timeout: 30_000,
      })
    }
    const push = await atDoor<{ subscription: unknown }>(page, "/v1/push")
    check("the switches turned the push on", push.subscription !== null)

    begin(3, "A new thread at the door")
    await page.goto(`${runner.url}/`)
    await page.getByText("Pick a folder").click()
    await page.locator('[data-slot="new-thread-no-folder"]').click()
    await page.getByRole("textbox").fill("Fix the login form")
    await page.getByRole("button", { name: "Send", exact: true }).click()
    await expect(page).toHaveURL(/\/threads\/[0-9a-f-]{36}$/)
    await expect(view).toContainText(reply)
    await expect(state).toHaveText("Done")
    const thread = page.url().split("/").at(-1) ?? ""
    check("the page shows the reply", true, reply)
    await untilSeen(runner, thread)

    begin(4, "A push of a thread that needs the owner")
    await page.goto(`${runner.url}/`)
    await page.getByText("Pick a folder").click()
    await page.locator('[data-slot="new-thread-no-folder"]').click()
    await page.getByRole("textbox").fill("Ask me first")
    await page.getByRole("button", { name: "Send", exact: true }).click()
    await expect(page).toHaveURL(/\/threads\/[0-9a-f-]{36}$/)
    const asks = page.url().split("/").at(-1) ?? ""
    // The owner looks at another page when the agent asks.
    await page.goto(`${runner.url}/automations`)
    await runner.release()
    await checkPush(page, pushes, {
      body: "Wants to run Bash",
      opens: `/threads/${asks}`,
    })
    // The card takes a click once it stood for half a second.
    await expect(async () => {
      await page
        .getByRole("button", { name: "Approve" })
        .click({ timeout: 1000 })
      await expect(state).toHaveText("Done", { timeout: 1000 })
    }).toPass()
    check("the answer at the door ended the turn", true)
    await untilSeen(runner, asks)

    begin(5, "An automation at its time")
    await page.goto(`${runner.url}/automations`)
    const due = nextMinute()
    const report = await makeAutomation(
      page,
      machine,
      "Morning report",
      once(due),
    )
    const historyOf = async ({ id }: Automation) => {
      const { runs } = (await runner.request(
        "GET",
        `/v1/automations/${id}/runs`,
      )) as { runs: AutomationRun[] }
      return runs
    }
    const ran = await until(() => historyOf(report), ended, 2 * MINUTE)
    const first = ran[0]
    check(
      "the clock of the runner started it once",
      outcomes(ran).join() === "ran x1",
      outcomes(ran),
    )
    check(
      "it started within 5s of its due time",
      Math.abs((first?.startedAt ?? 0) - due) < 5_000,
      `${(first?.startedAt ?? 0) - due}ms`,
    )
    await checkPush(page, pushes, {
      body: "Done",
      opens: `/threads/${first?.thread}`,
    })
    await expect(view).toContainText("Write the morning report")
    check("its thread is on the page", true)
    await untilSeen(runner, first?.thread ?? "")

    begin(6, "The runner stops, and a message waits")
    await page.goto(`${runner.url}/threads/${thread}`)
    await expect(state).toHaveText("Done")
    const pending = page.locator('[data-slot="thread-pending-message"]')
    await runner.restart(async () => {
      const { of: turns } = countTurns(runner.folder)
      check(
        "step 3 made one turn in the store",
        JSON.stringify(turns(thread)) ===
          JSON.stringify({
            messages: ["Fix the login form"],
            turns: 1,
            results: 1,
          }),
        turns(thread),
      )
      check("step 4 made one turn", turns(asks).turns === 1, turns(asks))
      const own = turns(first?.thread ?? "")
      check("step 5 made one turn", own.turns === 1, own)
      // First nothing answers. Then a front answers, with no runner behind it.
      await runner.offline(async () => {
        await page.reload()
        await expect(view.getByText(reply)).toBeVisible({ timeout: 30_000 })
        check("with no connection, the page opens and the thread shows", true)
        await page.getByRole("textbox").fill("Now the sign-up form")
        await page.getByRole("textbox").press("Enter")
        await expect(pending).toHaveCount(1)
        await page.reload()
        await expect(pending).toHaveCount(1, { timeout: 30_000 })
        check("the message waits, also after a reload", true)
      })
      await page.reload()
      await expect(view.getByText(reply)).toBeVisible({ timeout: 30_000 })
      await expect(pending).toHaveCount(1, { timeout: 30_000 })
      const line = page.locator('[data-slot="thread-delivery"]')
      await expect(line).toContainText("Waiting for", { timeout: 30_000 })
      check("behind a front with no runner, both are the same", true)
      check("no runner ran", processesOf(runner.folder).length === 0)
    })
    await expect(pending).toHaveCount(0, { timeout: 90_000 })
    await expect(state).toHaveText("Done", { timeout: 60_000 })
    await untilSeen(runner, thread)

    begin(7, "Due times that pass while no runner is there")
    await page.goto(`${runner.url}/automations`)
    const missed = nextMinute()
    // It is due 30m from now, and was 30m, 1h 30m and 2h 30m ago.
    const half = new Date(Date.now() - 30 * MINUTE)
    half.setUTCSeconds(0, 0)
    const old = new Date(Date.now() - 13 * HOUR)
    old.setUTCSeconds(0, 0)
    const late = await makeAutomation(page, machine, "Late", once(missed))
    const hourly = await makeAutomation(
      page,
      machine,
      "Hourly",
      cron(`${half.getUTCMinutes()} * * * *`),
    )
    const daily = await makeAutomation(
      page,
      machine,
      "Daily",
      cron(`${old.getUTCMinutes()} ${old.getUTCHours()} * * *`),
    )
    const reminder = await atDoor<Automation>(page, "/v1/automations", {
      kind: "reminder",
      name: "Bank",
      prompt: "Call the bank",
      madeBy: { kind: "page" },
      trigger: once(missed),
    })
    const all = [late, hourly, daily, reminder]
    const before = pushes.came().length
    await runner.restart(async () => {
      const { of: turns } = countTurns(runner.folder)
      check(
        "the message of step 6 arrived once, in one turn",
        JSON.stringify(turns(thread)) ===
          JSON.stringify({
            messages: ["Fix the login form", "Now the sign-up form"],
            turns: 2,
            results: 2,
          }),
        turns(thread),
      )
      // No test can wait for hours, so these two go back in the store.
      moveDue(runner.folder, hourly.id, half.getTime() - 2 * HOUR)
      moveDue(runner.folder, daily.id, old.getTime())
      // More than 1m, so that the start counts as late.
      await Bun.sleep(missed + 70_000 - Date.now())
    })
    const read = async () => {
      const found: Record<string, string[]> = {}
      for (const one of all) found[one.name] = outcomes(await historyOf(one))
      return found
    }
    const want: Record<string, RegExp> = {
      Late: /^ran x1, 1m late$/,
      Hourly: /^ran x1, 3\dm late\|missed \(runner_away\) x2$/,
      Daily: /^missed \(runner_away\) x1$/,
      Bank: /^ran x1, 1m late$/,
    }
    const fits = (found: Record<string, string[]>) =>
      Object.entries(want).every(([name, words]) =>
        words.test(found[name]?.join("|") ?? ""),
      )
    const found = await until(read, fits)
    const promises: Record<string, string> = {
      Late: "a due time that passed starts one late run",
      Hourly: "three due times fold into one run and one missed row",
      Daily: "a due time 13h ago starts nothing",
      Bank: "a late reminder still comes",
    }
    for (const [name, words] of Object.entries(want)) {
      const row = found[name]?.join("|") ?? ""
      check(promises[name] ?? name, words.test(row), row)
    }
    const texts = () =>
      pushes
        .came()
        .slice(before)
        .map(({ title, body }) => `${title}: ${body}`)
        .toSorted()
    await until(texts, (list) => list.length >= 4, 60_000)
    // A start after a crash, and its first tick, send nothing again.
    await runner.restart(undefined, { crash: true })
    await Bun.sleep(MINUTE + 10_000)
    const again = await read()
    check(
      "a crash (SIGKILL), a start and one more minute start nothing",
      JSON.stringify(again) === JSON.stringify(found),
    )
    const words = [
      /^Bank: Call the bank \(late by 1m\)$/,
      /^Daily: Missed\. It was due 13h ago, while this computer was off or asleep\.$/,
      /^Hourly, \w+ \d+: Done$/,
      /^Late, \w+ \d+: Done$/,
    ]
    const sent = texts()
    check(
      "each of the four sent its own push, once",
      sent.length === words.length &&
        words.every((word, index) => word.test(sent[index] ?? "")),
      sent,
    )
    const startedBy = async (one: Automation) =>
      (await historyOf(one)).find(({ outcome }) => outcome === "ran")?.thread ??
      `no thread of ${one.name}`
    const made = new Map([
      [thread, ["Fix the login form", "Now the sign-up form"]],
      [asks, ["Ask me first"]],
      [await startedBy(report), ["Write the morning report"]],
      [await startedBy(late), ["Write the late"]],
      [await startedBy(hourly), ["Write the hourly"]],
    ])

    begin(1, "No hub, no database and no connection to one")
    const processes = processesOf(runner.folder)
    const names = [...new Set(processes.flatMap((one) => one.names))]
    check(
      "the runner runs, and no process of the runner is a hub or a database",
      processes.length > 0 &&
        !processes.some(({ command }) => /platform\/|postgres/.test(command)),
      `${processes.length} processes`,
    )
    check(
      "no environment variable names a hub or a database",
      !names.some((name) => HUB_NAMES.test(name)),
      names.filter((name) => name.startsWith("TILLER_")),
    )
    // The routes of the runner and the files that it is built from.
    const hub = await runner
      .request("GET", "/v1/hub")
      .then((answer) => JSON.stringify(answer), String)
    const line = readdirSync("runner", {
      recursive: true,
      encoding: "utf8",
    }).filter((file) => /(^|\/)hub(\/|[.-])/.test(file))
    check(
      "no hub code can start",
      line.length === 0 && /path_unknown/.test(hub),
      { hub, line },
    )
    const source = await page.evaluate(
      (name) =>
        document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)
          ?.content,
      PAGE_SOURCE_META,
    )
    check("the page reads the runner", source === PAGE_FROM_RUNNER, source)
    return made
  } finally {
    await context.close()
  }
}

/**
 * An address passes when it is a DNS server at its port, or when a DNS answer
 * gave it for a push host. A probe of the C library has port 0.
 */
function isExpected(
  target: Target,
  servers: ReadonlySet<string>,
  answers: ReadonlyMap<string, ReadonlySet<string>>,
): boolean {
  if ("other" in target) return target.other === CACHE_SOCKET
  const { address, port } = target
  if (port === 53) return servers.has(address)
  const hosts = [...(answers.get(address) ?? [])]
  return (
    (port === 443 || port === 0) &&
    hosts.length > 0 &&
    hosts.every((host) => PUSH_HOSTS.test(host))
  )
}

/** The connections, once both logs are whole. */
function checkConnections(trace: string, netLog: string, origin: string) {
  const { targets, names, answers } = readTrace(readFileSync(trace, "utf8"))
  check(
    "the runner asked DNS for the push service only",
    names.length > 0 && names.every((name) => PUSH_HOSTS.test(name)),
    names,
  )
  const servers = resolvers()
  const strange = targets.filter(
    (target) => !isExpected(target, servers, answers),
  )
  check(
    "it reached the push service and the DNS server only, also on this machine",
    targets.length > 0 && strange.length === 0,
    (strange.length > 0 ? strange : targets).map(wordsOf).toSorted(),
  )
  const urls = readNetLog(netLog)
  const others = [
    ...new Set(
      urls.filter((url) => url.origin !== origin).map((url) => url.hostname),
    ),
  ]
  check(
    "Chromium asked the door, the push service and its own services only",
    urls.length > 0 &&
      others.every((host) => PUSH_HOSTS.test(host) || BROWSER_HOSTS.test(host)),
    others,
  )
  const paths = new Set(
    urls
      .filter((url) => url.origin === origin && url.pathname.startsWith("/v1/"))
      .map((url) => url.pathname.replaceAll(/[0-9a-f-]{36}/g, ":id")),
  )
  check(
    "no path of a hub is among its requests to the door",
    ![...paths].some((path) => /hub|runners/.test(path)),
    [...paths].toSorted(),
  )
}

async function main() {
  for (const tool of ["strace", "xdotool"]) {
    if (Bun.which(tool) === null) throw new Error(`Install ${tool} first.`)
  }
  for (const name of Object.keys(process.env)) {
    if (HUB_NAMES.test(name)) delete process.env[name]
  }
  await ensureBuild()
  const { stdout } = Bun.spawnSync(["git", "rev-parse", "HEAD"])
  const dirty = Bun.spawnSync(["git", "status", "--porcelain"]).stdout
  console.log(
    `Commit ${stdout.toString().trim()}${dirty.length > 0 ? ", with local changes" : ""}`,
  )
  const folder = await mkdtemp(join(tmpdir(), "no-server-"))
  const trace = join(folder, "trace")
  try {
    const runner = await startDoorRunner(
      {
        start: textStep(1, reply),
        resume: [],
        messages: [
          {
            has: "Ask me first",
            steps: [
              { kind: "hold" },
              {
                kind: "approval",
                request: {
                  step: null,
                  toolName: "Bash",
                  toolUseId: "use-1",
                  input: { command: "ls" },
                  reason: null,
                  question: "Run it?",
                  effect: "Runs a command.",
                  fields: [],
                  body: null,
                  calls: 1,
                },
              },
              ...textStep(1, "I did it."),
            ],
          },
        ],
      },
      {
        below: [
          "strace",
          "-f",
          "-qq",
          "--seccomp-bpf",
          "-A",
          "-o",
          trace,
          "-e",
          "trace=connect,sendto,sendmsg,sendmmsg,recvfrom,recvmsg,recvmmsg",
          "-xx",
          "-s",
          // The longest DNS answer over UDP is 1232 bytes.
          "1300",
        ],
      },
    )
    let made: Map<string, string[]> | null = null
    try {
      made = await run(runner, folder)
    } catch (error) {
      check(`step ${step} went to its end`, false, String(error))
    } finally {
      await runner.stop(() => {
        if (made === null) return
        console.log("\nThe store, after the last stop")
        checkStore(runner.folder, made)
      })
    }
    console.log("\nThe connections of step 1, from both logs")
    checkConnections(trace, join(folder, "net.json"), runner.url)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
  console.log(
    failures === 0
      ? `\nEach of the ${passes} checks passed.`
      : `\n${failures} of ${passes + failures} checks failed.`,
  )
  process.exit(failures === 0 ? 0 : 1)
}

await main()
