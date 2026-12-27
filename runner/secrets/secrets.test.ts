// chat.request_secret on a real runner core and a real tool server, with the
// fake driver (secret prompt issue 01). The fake agent calls the tool over
// HTTP with the token of its thread, as Claude Code does, and the test
// answers the card as the app does: the values sealed to the key of the
// request, in a `secret.answer` command.
import {
  REFUSAL,
  type Command,
  type DeltaEvent,
  type Receipt,
  type SecretRequestEvent,
  type SecretUpdateEvent,
} from "@jrnxf/tiller/chat/protocol"
import { afterEach, expect, mock, spyOn, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"

import { startRunner, type Runner } from "../core/core"
import {
  makeFakeDriver,
  stoppedResult,
  type FakeDriver,
  type FakeStep,
} from "../drivers/fake"
import { redactedSink } from "../mcp/redact"
import { makeTokenRegistry } from "../mcp/registry"
import { startToolServer, type ToolServer } from "../mcp/server"
import { markableTempdir } from "../repositories/markable-temp"
import { OUTSIDE } from "../tools/chat"
import { threadTools, toolInstructions } from "../tools/index"
import * as files from "./files"
import { secretsRoot } from "./files"
import { sealSecret, secretAad } from "./seal"
import { makeSecretValues } from "./values"

import type { ProcessTable } from "../thread/process"

const processes: ProcessTable = {
  startedAt: async () => null,
  bootedAt: async () => 0,
  end: async () => {},
}

const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

function tempFolder(prefix: string): string {
  const folder = mkdtempSync(join(markableTempdir(), prefix))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  return folder
}

/** A token as GitHub makes one: never a value that a test writes twice. */
function newToken(): string {
  return `ghp_${crypto.randomUUID().replaceAll("-", "")}xyz`
}

const ask = (toolUseId = "toolu_secret_1"): FakeStep => ({
  kind: "tool",
  server: "chat",
  name: "request_secret",
  toolUseId,
  input: {
    label: "GitHub token for the deploy",
    reason: "The deploy runs gh api with it.",
    fields: [
      { name: "token", label: "Personal access token" },
      { name: "note", label: "A note", secret: false, optional: true },
    ],
  },
})

type Setup = {
  data: string
  runner: Runner
  server: ToolServer
  drivers: Map<string, FakeDriver>
  tokens: Map<string, string>
  /** Each line that the runner logged. */
  lines: string[]
  stop(): Promise<void>
}

function setup(steps: () => FakeStep[], data = tempFolder("secret-data-")) {
  const registry = makeTokenRegistry()
  const secrets = makeSecretValues()
  const lines: string[] = []
  const server = startToolServer({
    registry,
    secrets,
    tools: threadTools,
    instructions: toolInstructions,
    log: (line) => lines.push(line),
  })
  const drivers = new Map<string, FakeDriver>()
  const tokens = new Map<string, string>()
  const runner = startRunner({
    folder: data,
    secrets,
    processes,
    sweepMs: 0,
    keepAwake: { setTurns() {}, stop() {} },
    onDeleted: (thread) => registry.revoke(thread),
    makeDriver({ thread, sink }) {
      const access = server.access(thread)
      tokens.set(thread, access.token)
      // As each real driver: its events go through the redact sink.
      const fake = makeFakeDriver({
        sink: redactedSink(sink, access),
        threadTools: access,
        script: () => ({
          steps: steps(),
          result: { ...stoppedResult, status: "success", subtype: "success" },
        }),
      })
      drivers.set(thread, fake)
      return fake
    },
  })
  server.bind(runner)
  let stopped: Promise<void> | null = null
  const stop = () => {
    stopped ??= (async () => {
      await server.stop()
      await runner.stop()
    })()
    return stopped
  }
  cleanups.push(stop)
  return { data, runner, server, drivers, tokens, lines, stop }
}

async function waitFor(check: () => boolean, what: string) {
  const deadline = Date.now() + 5_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
}

async function startThread(s: Setup): Promise<string> {
  const folder = tempFolder("secret-place-")
  await s.runner.repositories.add(folder, true)
  const thread = crypto.randomUUID()
  const receipt = await s.runner.command({
    id: crypto.randomUUID(),
    thread,
    type: "thread.create",
    runner: s.runner.id,
    place: { folder },
    provider: "fake",
    model: "",
    permissionMode: "plan",
    message: { id: crypto.randomUUID(), text: "Deploy it." },
  })
  expect(receipt.state).toBe("accepted")
  return thread
}

function requests(s: Setup, thread: string): SecretRequestEvent[] {
  return (s.runner.log(thread) ?? []).flatMap((entry) =>
    entry.event.type === "secret.request"
      ? [entry.event as SecretRequestEvent]
      : [],
  )
}

function updates(s: Setup, thread: string): SecretUpdateEvent[] {
  return (s.runner.log(thread) ?? []).flatMap((entry) =>
    entry.event.type === "secret.update"
      ? [entry.event as SecretUpdateEvent]
      : [],
  )
}

async function openCard(s: Setup, thread: string, index = 0) {
  await waitFor(
    () => requests(s, thread).length > index,
    "the secret card opens",
  )
  const card = requests(s, thread)[index]
  if (card === undefined) throw new Error("No card.")
  return card
}

/** Answers a card as the app does: sealed to its key, for its id. */
async function answer(
  s: Setup,
  thread: string,
  card: SecretRequestEvent,
  values: Record<string, string>,
  aad = secretAad(thread, card.id),
): Promise<Receipt> {
  const sealed = await sealSecret(card.key, aad, values)
  const command: Command = {
    id: crypto.randomUUID(),
    thread,
    type: "secret.answer",
    secret: card.id,
    answer: sealed,
  }
  return s.runner.command(command)
}

function filesOf(s: Setup): Record<string, string> {
  const last = s.drivers.values().next().value?.toolAnswers.at(-1)
  if (last === undefined || last.isError) {
    throw new Error(`No files: ${last?.text ?? "no answer"}`)
  }
  return (JSON.parse(last.text) as { files: Record<string, string> }).files
}

/** Each file under `folder`, with its bytes. */
function everyFile(folder: string): { path: string; bytes: Buffer }[] {
  if (!existsSync(folder)) return []
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const path = join(entry.parentPath, entry.name)
      return { path, bytes: readFileSync(path) }
    })
}

/** Calls `chat.show` as the agent of `thread`. */
async function show(s: Setup, thread: string, path: string): Promise<string> {
  const response = await fetch(`${s.server.url}/mcp/chat`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${s.tokens.get(thread) ?? ""}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "show", arguments: { path } },
    }),
  })
  const body = (await response.json()) as {
    result: { content: { text: string }[] }
  }
  return body.result.content[0]?.text ?? ""
}

// Bugs: "a token that the owner gave to an agent is in the command table of
// the runner", "a token that the owner gave shows in the thread when the
// agent prints its file", "a token that comes in two parts of a live stream
// shows in the thread", "the secret file is still on disk after its turn
// ended", "chat.show shows a secret file in the chat", and "a password
// with a quote, a backslash or a tab is stored in clear, because JSON
// escapes them".
test("a token that the owner gives an agent reaches its file and no stored row, log line or stream", async () => {
  // A password, not a token of GitHub: the `!` and the `.` are no token
  // characters, so only the hold of a live value keeps the first part back.
  // JSON escapes the `\`, the `"` and the tab, so a stored row holds the
  // value only in its escaped form.
  const token = `s3cr3t!pa\\ss"wo\trd.#${crypto.randomUUID().slice(0, 8)}`
  const escaped = JSON.stringify(token).slice(1, -1)
  const forms = [token, escaped, JSON.stringify(escaped).slice(1, -1)]
  const holds = (text: string) => forms.some((form) => text.includes(form))
  const cut = 9
  const lines: string[] = []
  for (const method of ["log", "error", "warn"] as const) {
    const spy = spyOn(console, method).mockImplementation((...parts) => {
      lines.push(parts.map(String).join(" "))
    })
    cleanups.push(() => spy.mockRestore())
  }
  const s = setup(() => [
    ask(),
    // The agent prints the file: in a live stream, in two parts, and in the
    // stored result of the command.
    {
      kind: "live",
      delta: {
        type: "text.delta",
        step: 1,
        stored: false,
        text: `The token is ${token.slice(0, cut)}`,
      },
    },
    {
      kind: "live",
      delta: {
        type: "text.delta",
        step: 1,
        stored: false,
        text: `${token.slice(cut)}, done.`,
      },
    },
    {
      kind: "event",
      event: {
        type: "tool.result",
        step: 1,
        toolUseId: "toolu_cat",
        isError: false,
        output: `${token}\n`,
      },
    },
    // The agent prints it as JSON, as `jq` does: the escaped form is in the
    // text itself.
    {
      kind: "event",
      event: {
        type: "tool.result",
        step: 1,
        toolUseId: "toolu_jq",
        isError: false,
        output: JSON.stringify({ password: token }),
      },
    },
    // The value in the input of an approval, and in the saved data.
    {
      kind: "approval",
      request: {
        step: 1,
        toolName: "Bash",
        toolUseId: "toolu_echo",
        input: { command: `echo '${token}' | gh auth login --with-token` },
        reason: null,
        question: "Run this command?",
        effect: "It runs a command.",
        fields: [],
        body: null,
        calls: 1,
      },
    },
    { kind: "saved", data: { note: `the password is ${token}` } },
    { kind: "hold" },
  ])
  const thread = await startThread(s)
  const deltas: DeltaEvent[] = []
  const stream = s.runner.follow(thread, null)
  if (stream === null) throw new Error("No stream.")
  void (async () => {
    for await (const frame of stream.frames) {
      if (frame.type === "delta") deltas.push(frame.delta as DeltaEvent)
    }
  })()
  cleanups.push(() => stream.close())

  const card = await openCard(s, thread)
  expect(s.runner.state(thread)?.state).toBe("waiting")
  expect(card.fields.map((field) => field.name)).toEqual(["token", "note"])
  expect((await answer(s, thread, card, { token, note: "" })).state).toBe(
    "accepted",
  )
  const fake = s.drivers.get(thread)
  await waitFor(
    () =>
      (s.runner.log(thread) ?? []).some(
        (entry) => entry.event.type === "approval",
      ),
    "the approval opens",
  )
  const approval = (s.runner.log(thread) ?? []).find(
    (entry) => entry.event.type === "approval",
  )?.event as { id: string } | undefined
  expect(
    (
      await s.runner.command({
        id: crypto.randomUUID(),
        thread,
        type: "approval.answer",
        approval: approval?.id ?? "",
        answer: "approve",
      })
    ).state,
  ).toBe("accepted")
  await fake?.held()

  // The agent got a path, and the path holds the exact value.
  const files = filesOf(s)
  expect(Object.keys(files)).toEqual(["token"])
  const path = files["token"] ?? ""
  expect(readFileSync(path, "utf8")).toBe(token)
  expect(updates(s, thread)).toEqual([
    { type: "secret.update", id: card.id, state: "given", given: ["token"] },
  ])
  // The agent cannot show the file to the chat.
  expect(await show(s, thread, path)).toBe(OUTSIDE)

  // The value is marked in the stored result and in the live stream.
  const result = (s.runner.log(thread) ?? []).find(
    (entry) =>
      entry.event.type === "tool.result" &&
      (entry.event as { toolUseId?: string }).toolUseId === "toolu_cat",
  )
  expect(JSON.stringify(result?.event)).toContain("[redacted]")
  expect(holds(JSON.stringify(s.runner.log(thread)))).toBe(false)
  const live = deltas
    .map((delta) => ("text" in delta ? delta.text : ""))
    .join("")
  expect(live).toContain("The token is [redacted], done.")

  // The turn ends: the file and its folders go.
  fake?.release()
  await waitFor(() => s.runner.state(thread)?.state === "idle", "the turn ends")
  expect(existsSync(path)).toBe(false)
  expect(existsSync(join(secretsRoot(s.data), thread))).toBe(false)

  // No stored row, no log line and no frame holds the value.
  await s.stop()
  const needles = forms.map((form) => Buffer.from(form))
  const leaks = everyFile(s.data).filter(({ bytes }) =>
    needles.some((needle) => bytes.includes(needle)),
  )
  expect(leaks.map((leak) => leak.path)).toEqual([])
  expect(holds(JSON.stringify(s.runner.log(thread)))).toBe(false)
  expect(holds(JSON.stringify(deltas))).toBe(false)
  expect([...lines, ...s.lines].filter(holds)).toEqual([])
})

// Bug: "an answer sealed for one card opens another card".
test("an answer sealed for another card is refused, and the card stays open", async () => {
  const s = setup(() => [ask(), { kind: "hold" }])
  const thread = await startThread(s)
  const card = await openCard(s, thread)
  const token = newToken()

  const forOther = await answer(
    s,
    thread,
    card,
    { token },
    secretAad(thread, crypto.randomUUID()),
  )
  expect(forOther).toMatchObject({
    state: "refused",
    reason: { code: REFUSAL.secretInvalid },
  })
  const otherThread = await answer(
    s,
    thread,
    card,
    { token },
    secretAad(crypto.randomUUID(), card.id),
  )
  expect(otherThread).toMatchObject({
    state: "refused",
    reason: { code: REFUSAL.secretInvalid },
  })
  expect(existsSync(join(secretsRoot(s.data), thread))).toBe(false)
  expect(updates(s, thread)).toEqual([])
  expect(s.runner.state(thread)?.state).toBe("waiting")

  // The card still takes the right answer.
  expect((await answer(s, thread, card, { token })).state).toBe("accepted")
})

// Bug: "an answer with a field that the card did not ask for writes a file
// of that name".
test("an answer with a field that the card lacks is refused and writes no file", async () => {
  const s = setup(() => [ask(), { kind: "hold" }])
  const thread = await startThread(s)
  const card = await openCard(s, thread)

  const answers: Record<string, string>[] = [
    { token: newToken(), extra: "a value the card did not ask for" },
    { note: "no token" },
  ]
  for (const values of answers) {
    expect(await answer(s, thread, card, values)).toMatchObject({
      state: "refused",
      reason: { code: REFUSAL.secretInvalid },
    })
  }
  expect(existsSync(join(secretsRoot(s.data), thread))).toBe(false)
  expect(s.runner.state(thread)?.state).toBe("waiting")
})

// Bug: "a second answer to a card that closed writes a file".
test("an answer to a card that the owner declined writes no file", async () => {
  const s = setup(() => [ask(), { kind: "hold" }])
  const thread = await startThread(s)
  const card = await openCard(s, thread)

  const declined = await s.runner.command({
    id: crypto.randomUUID(),
    thread,
    type: "secret.answer",
    secret: card.id,
    answer: "decline",
  })
  expect(declined.state).toBe("accepted")
  await s.drivers.get(thread)?.held()
  expect(s.drivers.get(thread)?.toolAnswers.at(-1)?.text).toBe(
    JSON.stringify({ state: "declined" }),
  )

  expect(await answer(s, thread, card, { token: newToken() })).toMatchObject({
    state: "refused",
    reason: { code: REFUSAL.secretClosed },
  })
  expect(existsSync(join(secretsRoot(s.data), thread))).toBe(false)
  expect(updates(s, thread).map((update) => update.state)).toEqual(["declined"])
})

// Bug: "a kill of the runner leaves a secret file on disk after the next
// start".
test("the next start of the runner removes the secret files that a kill left", () => {
  const data = tempFolder("secret-data-")
  const left = join(secretsRoot(data), crypto.randomUUID(), crypto.randomUUID())
  mkdirSync(left, { recursive: true, mode: 0o700 })
  writeFileSync(join(left, "token"), newToken(), { mode: 0o600 })
  expect(statSync(join(left, "token")).isFile()).toBe(true)

  setup(() => [], data)
  expect(existsSync(secretsRoot(data))).toBe(false)
})

// Bug: "a secret card stays open after the owner stopped its turn", so the
// thread shows that it needs a secret with no agent to take it.
test("a stop of the turn closes its secret card", async () => {
  const s = setup(() => [ask(), { kind: "hold" }])
  const thread = await startThread(s)
  const card = await openCard(s, thread)
  const turn = s.runner.caller(thread)?.turn ?? ""

  const stop = await s.runner.command({
    id: crypto.randomUUID(),
    thread,
    type: "turn.cancel",
    turn,
  })
  expect(stop.state).toBe("accepted")
  await waitFor(() => s.runner.state(thread)?.state === "idle", "the turn ends")

  expect(updates(s, thread)).toEqual([
    { type: "secret.update", id: card.id, state: "cancelled", given: [] },
  ])
  expect(await answer(s, thread, card, { token: newToken() })).toMatchObject({
    state: "refused",
    reason: { code: REFUSAL.secretClosed },
  })
})

// Bug: "a second start of the runner deletes the secret files of the runner
// that runs", before it fails on the lock of the store.
test("a second start of the runner on the same folder keeps the files of the live one", async () => {
  const data = tempFolder("secret-data-")
  setup(() => [], data)
  const live = join(secretsRoot(data), crypto.randomUUID(), crypto.randomUUID())
  mkdirSync(live, { recursive: true, mode: 0o700 })
  writeFileSync(join(live, "token"), newToken(), { mode: 0o600 })

  expect(() =>
    startRunner({
      folder: data,
      processes,
      sweepMs: 0,
      keepAwake: { setTurns() {}, stop() {} },
      makeDriver() {
        throw new Error("No thread starts.")
      },
    }),
  ).toThrow()
  expect(existsSync(join(live, "token"))).toBe(true)
})

// Bug: "a stop of the runner while an answer opens leaves its secret file on
// disk until the next start". The host removed the files of the thread at
// once, and the answer wrote its file after that.
test("a stop of the runner between the open of an answer and its write leaves no file", async () => {
  const real = { ...files }
  const reached = Promise.withResolvers<void>()
  const dropped = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  mock.module("./files", () => ({
    ...real,
    async writeSecretFiles(...args: Parameters<typeof real.writeSecretFiles>) {
      reached.resolve()
      await gate.promise
      return real.writeSecretFiles(...args)
    },
    async removeThreadSecrets(
      ...args: Parameters<typeof real.removeThreadSecrets>
    ) {
      await real.removeThreadSecrets(...args)
      dropped.resolve()
    },
  }))
  cleanups.push(() => {
    mock.module("./files", () => real)
  })
  const s = setup(() => [ask(), { kind: "hold" }])
  const thread = await startThread(s)
  const card = await openCard(s, thread)

  const answered = answer(s, thread, card, { token: newToken() }).catch(
    () => null,
  )
  await reached.promise
  const stopped = s.runner.stop()
  await dropped.promise
  gate.resolve()
  await stopped
  await answered

  expect(everyFile(secretsRoot(s.data))).toEqual([])
})
