// Records real Agent SDK message streams as test fixtures (spec 13, risk U4).
// Usage: bun run scripts/record-sdk.ts [--raw <folder>] [name...]
//        bun run scripts/record-sdk.ts --rescrub <folder>
//
// This is a development tool, not a part of the runner. It runs under the stored
// Claude login of the development machine: it removes every CLAUDE* and
// ANTHROPIC* variable from the child env and sets no config directory, as
// the checks C1 and C2 did.
//
// Each stream is scrubbed (scripts/scrub.ts) and written to
// tests/fixtures/sdk/<name>.jsonl, one SDK message per line. The script
// refuses to write a file that still holds a leak. --raw also writes the
// streams with only thread tokens removed to a folder outside the repository, to audit the
// scrubber. --rescrub writes the fixtures again from such a folder, with no
// query, after a change to the scrubber.

import {
  createSdkMcpServer,
  query,
  tool,
  type HookCallback,
  type Options,
  type SDKMessage,
  type SDKUserMessage,
  type SessionStore,
} from "@anthropic-ai/claude-agent-sdk"
import { threadLinkPrefix } from "@jrnxf/tiller/chat/protocol"
import { type UserContent } from "@jrnxf/tiller/chat/server"
import { randomUUID } from "node:crypto"
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"

import { makeAttachmentCopies } from "../runner/attachments/copies"
import { makeAttachmentStore } from "../runner/attachments/store"
import { makeChildren } from "../runner/core/children"
import { startRunner } from "../runner/core/core"
import { claudeModes } from "../runner/drivers/claude/choices"
import { isReadBack, userContent } from "../runner/drivers/claude/input"
import { makeFakeDriver, stoppedResult } from "../runner/drivers/fake"
import { makeGithubClient } from "../runner/github/client"
import { makeTokenRegistry } from "../runner/mcp/registry"
import { startToolServer } from "../runner/mcp/server"
import { openStore } from "../runner/store/store"
import { threadTools, toolInstructions } from "../runner/tools"
import {
  createScrubber,
  findLeaks,
  inventedUuid,
  scrubTokens,
  type PathRule,
} from "./scrub"

import type { ThreadSummary } from "@jrnxf/tiller/chat/protocol"

const model = "claude-haiku-5-5"
const fixtureDir = join(import.meta.dir, "..", "tests", "fixtures", "sdk")
function flag(name: string): string | undefined {
  const at = process.argv.indexOf(name)
  return at >= 0 ? process.argv[at + 1] : undefined
}
const rawDir = flag("--raw")
const rescrubDir = flag("--rescrub")

const env: Record<string, string | undefined> = {}
for (const [key, value] of Object.entries(process.env)) {
  if (/^(CLAUDE|ANTHROPIC)/i.test(key)) continue
  env[key] = value
}

// The SDK keys sessions on cwd. An empty folder keeps the recordings apart
// from any project. The real path matters on macOS, where tmpdir() is a link.
const cwd = realpathSync(mkdtempSync(join(tmpdir(), "record-sdk-")))
function pathRules(folder: string): PathRule[] {
  return [
    { real: folder, invented: "/home/user/agent" },
    // The SDK names the session folder of a cwd this way.
    {
      real: folder.replace(/[^A-Za-z0-9]/g, "-"),
      invented: "-home-user-agent",
    },
    { real: homedir(), invented: "/home/user" },
  ]
}

let queries = 0
let totalCost = 0

const text = (value: string) => ({
  content: [{ type: "text" as const, text: value }],
})

// One in-process server with one read tool and three write tools. The write
// tools carry the required `reason` field of an `ask` tool (spec 5.7).
const reason = z.string().describe("Why you make this call.")
const demo = createSdkMcpServer({
  name: "demo",
  version: "1.0.0",
  tools: [
    tool(
      "read_note",
      "Reads a note by its name.",
      { name: z.string() },
      async ({ name }) => text(`Note ${name}: eggs, milk, bread.`),
    ),
    tool(
      "save_note",
      "Saves a note.",
      { title: z.string(), body: z.string(), reason },
      async ({ title }) => text(`Saved the note ${title}.`),
    ),
    tool(
      "send_mail",
      "Sends a mail.",
      { to: z.string(), subject: z.string(), reason },
      async ({ to }) => text(`Sent the mail to ${to}.`),
    ),
    tool(
      "add_event",
      "Adds a calendar event.",
      { title: z.string(), date: z.string(), reason },
      async ({ title }) => text(`Added the event ${title}.`),
    ),
  ],
})

type Decision = "allow" | "deny" | "defer"

function hook(
  decide: (name: string, id: string, input: unknown) => Decision,
  denyReason?: string,
): Options["hooks"] {
  const callback: HookCallback = async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {}
    const decision = decide(
      input.tool_name,
      input.tool_use_id,
      input.tool_input,
    )
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: decision,
        ...(decision === "deny"
          ? { permissionDecisionReason: denyReason }
          : {}),
      },
    }
  }
  return { PreToolUse: [{ hooks: [callback] }] }
}

const allowAll = hook(() => "allow")
const deferAll = hook(() => "defer")

function options(extra: Partial<Options>): Options {
  return {
    model,
    cwd,
    env,
    strictMcpConfig: true,
    settingSources: [],
    tools: [],
    includePartialMessages: true,
    systemPrompt: "You are a test agent. Keep every reply short.",
    maxTurns: 6,
    ...extra,
  }
}

async function run(
  prompt: string,
  opts: Options,
  tokens: readonly string[] = [],
): Promise<SDKMessage[]> {
  queries++
  const messages: SDKMessage[] = []
  try {
    for await (const message of query({ prompt, options: opts })) {
      messages.push(message)
    }
  } catch (error) {
    // The iterator throws after an error result (seen with error_max_turns).
    // The messages before the throw are the recording.
    const detail = scrubTokens(String(error), tokens)
    if (!messages.some((m) => m.type === "result")) {
      if (tokens.length === 0) throw error
      // oxlint-disable-next-line eslint/preserve-caught-error -- The original cause may expose the bearer token.
      throw new Error(detail)
    }
    console.log(`the query threw after its result: ${detail.split("\n")[0]}`)
  }
  // total_cost_usd is a running total for the session, and a resume starts
  // from the saved total. So the cost of a query is the change from its
  // first result (the replayed defer of a resume) to its last one.
  const costs = messages.flatMap((m) =>
    m.type === "result" ? [m.total_cost_usd] : [],
  )
  const first = messages.find((m) => m.type === "result")
  const replayed =
    first?.type === "result" &&
    first.terminal_reason === "tool_deferred_unavailable"
  totalCost += (costs.at(-1) ?? 0) - (replayed ? (costs[0] ?? 0) : 0)
  return messages
}

function sessionId(messages: SDKMessage[]): string {
  const init = messages.find((m) => m.type === "system" && m.subtype === "init")
  if (!init) throw new Error("the stream has no system:init message")
  return init.session_id
}

function lastResult(messages: SDKMessage[]) {
  const results = messages.filter((m) => m.type === "result")
  const last = results.at(-1)
  if (!last) throw new Error("the stream has no result message")
  return last
}

type Stream = { name: string; messages: SDKMessage[] }

// Streams of one recording share one scrubber, so the ids of a defer and of
// its resume stay linked.
function write(
  streams: Stream[],
  folder = cwd,
  tokens: readonly string[] = [],
  more: readonly PathRule[] = [],
): void {
  const scrub = createScrubber({
    paths: [...more, ...pathRules(folder)],
    tokens,
  })
  for (const stream of streams) {
    if (rawDir) {
      mkdirSync(rawDir, { recursive: true })
      writeFileSync(
        join(rawDir, `${stream.name}.jsonl`),
        stream.messages
          .map((m) => scrubTokens(JSON.stringify(m), tokens))
          .join("\n") + "\n",
      )
    }
    const lines = stream.messages.map((m) => JSON.stringify(scrub(m)))
    const body = lines.join("\n") + "\n"
    const leaks = findLeaks(body, undefined, tokens)
    if (leaks.length > 0) {
      throw new Error(`${stream.name}: leaks after scrub:\n${leaks.join("\n")}`)
    }
    writeFileSync(join(fixtureDir, `${stream.name}.jsonl`), body)
    console.log(`wrote ${stream.name}.jsonl (${lines.length} messages)`)
  }
}

// 1. A text turn with deltas.
async function recordText(): Promise<void> {
  const messages = await run(
    "Write two short sentences about the sea.",
    options({}),
  )
  write([{ name: "text", messages }])
}

// 2. A thinking block. The SDK sends thinking only when the option asks for
// it, and newer models omit the thinking text unless display is "summarized".
async function recordThinking(): Promise<void> {
  const messages = await run(
    "What is 17 times 23? Think step by step, then reply with the number only.",
    options({
      thinking: { type: "enabled", budgetTokens: 2048, display: "summarized" },
    }),
  )
  const thinks = messages.some(
    (m) =>
      m.type === "assistant" &&
      m.message.content.some((block) => block.type === "thinking"),
  )
  if (!thinks) throw new Error("thinking: the stream has no thinking block")
  write([{ name: "thinking", messages }])
}

// 3. A read tool that runs.
async function recordToolCall(): Promise<void> {
  const messages = await run(
    'Call the tool mcp__demo__read_note with the name "groceries". Then reply with the note text.',
    options({ mcpServers: { demo }, hooks: allowAll }),
  )
  write([{ name: "tool-call", messages }])
}

// 4. A defer, then a resume in a new query() with allow or with deny.
async function recordDefer(answer: "allow" | "deny"): Promise<void> {
  const prompt =
    'Save a note with the title "trip" and the body "pack the tent". ' +
    "Use the tool mcp__demo__save_note. Then reply with one short sentence."
  const start = await run(
    prompt,
    options({ mcpServers: { demo }, hooks: deferAll }),
  )
  const deferred = lastResult(start)
  if (deferred.stop_reason !== "tool_deferred") {
    throw new Error(`defer-${answer}: the start did not defer`)
  }
  const resume = await run(
    "",
    options({
      mcpServers: { demo },
      resume: sessionId(start),
      hooks: hook(
        () => answer,
        "The owner denied this call. Note from the owner: not now, the trip is cancelled.",
      ),
    }),
  )
  write([
    { name: `defer-${answer}.start`, messages: start },
    { name: `defer-${answer}.resume`, messages: resume },
  ])
}

// 5. Several ask calls in one turn, with the rule of spec 5.7: defer every
// call, and on resume allow a call whose name and input equal a stored one,
// one time only.
async function recordAsks(
  name: string,
  tools: string[],
  labels: string[],
): Promise<void> {
  type Stored = { id: string; name: string; input: string; used: boolean }
  const stored: Stored[] = []
  let deferredId: string | undefined
  const rule = hook((toolName, id, input) => {
    const key = JSON.stringify(input)
    if (id === deferredId) {
      const byId = stored.find((s) => s.id === id)
      if (byId) byId.used = true
      return "allow"
    }
    const match = stored.find(
      (s) => !s.used && s.name === toolName && s.input === key,
    )
    if (match) {
      match.used = true
      return "allow"
    }
    stored.push({ id, name: toolName, input: key, used: false })
    return "defer"
  })
  const prompt =
    `Use these tools: ${labels.join(", ")}. ` +
    `Call ${tools.join(", ")} in parallel. ` +
    "After the results come back, reply with the single word done."
  const streams: Stream[] = []
  let messages = await run(
    prompt,
    options({ mcpServers: { demo }, hooks: rule }),
  )
  streams.push({ name: `${name}.start`, messages })
  for (let cycle = 1; cycle <= 3; cycle++) {
    const last = lastResult(messages)
    if (last.stop_reason !== "tool_deferred") break
    if (last.subtype !== "success" || !last.deferred_tool_use) {
      throw new Error(`${name}: a deferred result without deferred_tool_use`)
    }
    deferredId = last.deferred_tool_use.id
    messages = await run(
      "",
      options({
        mcpServers: { demo },
        hooks: rule,
        resume: sessionId(messages),
      }),
    )
    streams.push({
      name: cycle === 1 ? `${name}.resume` : `${name}.resume-${cycle}`,
      messages,
    })
  }
  write(streams)
}

// 6. An error result: the turn limit hits after the first tool call.
async function recordMaxTurns(): Promise<void> {
  const messages = await run(
    'Call the tool mcp__demo__read_note with the name "groceries". Then reply with the note text.',
    options({ mcpServers: { demo }, hooks: allowAll, maxTurns: 1 }),
  )
  write([{ name: "error-max-turns", messages }])
}

// A store that drops every append, to record the mirror_error message.
const failingStore: SessionStore = {
  append: async () => {
    throw new Error("the fixture store drops every append")
  },
  load: async () => null,
}

async function recordMirrorError(): Promise<void> {
  const messages = await run(
    "Reply with the single word ok.",
    options({ sessionStore: failingStore }),
  )
  write([{ name: "mirror-error", messages }])
}

// The agents give their result sentence as structured output (spec 5.3).
async function recordStructuredOutput(): Promise<void> {
  const messages = await run(
    "Check the sea weather and give the result. The weather is calm.",
    options({
      outputFormat: {
        type: "json_schema",
        schema: {
          type: "object",
          properties: {
            sentence: { type: "string" },
            label: { type: "string" },
          },
          required: ["sentence"],
          additionalProperties: false,
        },
      },
    }),
  )
  write([{ name: "structured-output", messages }])
}

// A query in streaming input mode, as the runner's Claude driver runs a turn,
// with each user message read back (`--replay-user-messages`). `react` sees
// each message and may send another user message. The input closes at the
// first result with no queued turn after the replay of each message sent,
// as the driver ends a turn, once `done` says so, or after a minute.
async function runStream(
  first: string | UserContent,
  opts: Options,
  react: (message: SDKMessage, send: (text: string) => void) => void,
  done: () => boolean,
): Promise<SDKMessage[]> {
  queries++
  const messages: SDKMessage[] = []
  const pending: SDKUserMessage[] = []
  const unread = new Set<string>()
  let wake: (() => void) | null = null
  let closed = false
  const close = () => {
    closed = true
    wake?.()
  }
  const send = (content: string | UserContent) => {
    const uuid = randomUUID()
    unread.add(uuid)
    pending.push({
      type: "user",
      message: { role: "user", content },
      parent_tool_use_id: null,
      priority: "next",
      uuid,
    })
    wake?.()
  }
  async function* input(): AsyncGenerator<SDKUserMessage> {
    while (true) {
      const next = pending.shift()
      if (next !== undefined) {
        yield next
        continue
      }
      if (closed) return
      await new Promise<void>((resolve) => (wake = resolve))
      wake = null
    }
  }
  const timer = setTimeout(close, 60_000)
  send(first)
  for await (const message of query({
    prompt: input(),
    options: { ...opts, extraArgs: { "replay-user-messages": null } },
  })) {
    messages.push(message)
    if (isReadBack(message)) {
      unread.delete(message.uuid)
    }
    react(message, send)
    if (
      message.type === "result" &&
      (message.queued_turn_count ?? 0) === 0 &&
      unread.size === 0 &&
      done()
    ) {
      close()
    }
  }
  clearTimeout(timer)
  const last = messages.findLast((m) => m.type === "result")
  totalCost += last?.type === "result" ? last.total_cost_usd : 0
  return messages
}

// 7. A steer sent at the last assistant message of a text answer, the
// moment before Claude Code gives its result (runner spec 5.3, the read
// of a steer). The stream shows where the replay of the steer comes.
async function recordSteerLate(): Promise<void> {
  let sent = false
  const messages = await runStream(
    "Write two short sentences about the sea.",
    options({}),
    (message, send) => {
      if (sent || message.type !== "assistant") return
      sent = true
      send("Then say bye in one word.")
    },
    () => sent,
  )
  write([{ name: "steer-late", messages }])
}

// 8. A steer sent at the tool call, so Claude Code folds it into the turn
// before its next model call.
async function recordSteerTool(): Promise<void> {
  let sent = false
  const messages = await runStream(
    'Call the tool mcp__demo__read_note with the name "groceries". Then reply with the note text.',
    options({ mcpServers: { demo }, hooks: allowAll }),
    (message, send) => {
      if (sent || message.type !== "assistant") return
      if (!message.message.content.some((block) => block.type === "tool_use"))
        return
      sent = true
      send("Then say bye in one word.")
    },
    () => sent,
  )
  write([{ name: "steer-tool", messages }])
}

// 9. A notice turn: a shell in the background ends after the result, and
// Claude Code starts a turn of its own with a model call. A prompt sent at
// the notice shows whether that turn holds it.
async function recordNoticePrompt(): Promise<void> {
  let sent = false
  const messages = await runStream(
    "Run the shell command `sleep 3` with the Bash tool in the background " +
      "(run_in_background: true). Do not wait for it. " +
      "Reply with the single word started.",
    options({ tools: ["Bash"], hooks: allowAll }),
    (message, send) => {
      if (sent) return
      if (message.type !== "system" || message.subtype !== "task_notification")
        return
      sent = true
      send("Reply with the single word ok.")
    },
    () => sent,
  )
  write([{ name: "notice-prompt", messages }])
}

// 10. One message with a small PNG and a one-page PDF (runner issue 10). The
// store and the copies of the runner hold the files in a data folder under
// `Application Support`, and the builder of the Claude driver makes the
// message: the PNG as an image block, the PDF as a line with the path of its
// copy. The folder of the copies is in `additionalDirectories`, and no hook
// allows the Read: the folder alone lets the agent read the copy.
async function recordAttachments(): Promise<void> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "record-files-")))
  const data = join(root, "Application Support", "tiller")
  const thread = "11111111-1111-4111-8111-111111111111"
  const store = openStore({ folder: data })
  try {
    const files = makeAttachmentStore({ folder: data, rows: store.attachments })
    const copies = makeAttachmentCopies({ folder: data, store: files })
    const fixtures = join(import.meta.dir, "..", "tests", "fixtures", "files")
    const read = (name: string) => readFileSync(join(fixtures, name))
    const refs = [
      await files.put(read("red-square.png"), "red-square.png"),
      await files.put(read("one-page.pdf"), "one-page.pdf"),
    ].map(({ id, name, kind, bytes }) => ({ id, name, kind, bytes }))
    const content = await userContent({
      id: randomUUID(),
      text:
        "Say the color of the image in one word. Then read the PDF with " +
        "the Read tool, and reply with the word that it names.",
      attachments: refs,
      files: await copies.files(thread, refs),
    })
    const messages = await runStream(
      content,
      options({
        tools: ["Read"],
        additionalDirectories: [copies.folder(thread)],
        // A delta of the Read input holds a part of the path, and the
        // scrubber finds only a whole path.
        includePartialMessages: false,
      }),
      () => undefined,
      () => true,
    )
    write(
      [{ name: "attachments", messages }],
      cwd,
      [],
      [
        {
          real: data,
          invented: "/home/user/Library/Application Support/tiller",
        },
      ],
    )
  } finally {
    store.close()
    rmSync(root, { recursive: true, force: true })
  }
}

// 11. A dev server across two turns (runner spec 5.13, runner issue 15). The
// first turn starts a small HTTP server with the Bash tool in the
// background. The input stays open while the task lives, so the second
// message goes into the same Claude Code process, which fetches the page.
// Then the script stops the task with stopTask and closes the input, so no
// server is left. The port is fixed, so the recording holds no random one.
async function recordLiveQuery(): Promise<void> {
  const port = 48761
  const probe = Bun.listen({
    hostname: "127.0.0.1",
    port,
    socket: { data() {} },
  })
  probe.stop(true)
  queries++
  const messages: SDKMessage[] = []
  const pending: SDKUserMessage[] = []
  const unread = new Set<string>()
  let tasks: string[] = []
  let answers = 0
  let stopping = false
  let wake: (() => void) | null = null
  let closed = false
  const close = () => {
    closed = true
    wake?.()
  }
  const send = (text: string) => {
    const uuid = randomUUID()
    unread.add(uuid)
    pending.push({
      type: "user",
      message: { role: "user", content: text },
      parent_tool_use_id: null,
      uuid,
    })
    wake?.()
  }
  async function* input(): AsyncGenerator<SDKUserMessage> {
    while (true) {
      const next = pending.shift()
      if (next !== undefined) {
        yield next
        continue
      }
      if (closed) return
      await new Promise<void>((resolve) => (wake = resolve))
      wake = null
    }
  }
  const running = query({
    prompt: input(),
    options: {
      ...options({ tools: ["Bash"], hooks: allowAll }),
      extraArgs: { "replay-user-messages": null },
      perTaskStopAffordance: true,
    },
  })
  const timer = setTimeout(close, 120_000)
  send(
    "Use the Bash tool with run_in_background: true to run exactly " +
      `\`python3 -m http.server ${port} --bind 127.0.0.1\`. ` +
      "Do not wait for it and do not check it. Reply with the single word started.",
  )
  for await (const message of running) {
    messages.push(message)
    if (isReadBack(message)) unread.delete(message.uuid)
    if (
      message.type === "system" &&
      message.subtype === "background_tasks_changed"
    ) {
      tasks = message.tasks.map((task) => task.task_id)
      if (stopping && tasks.length === 0) close()
    }
    if (
      message.type !== "result" ||
      (message.queued_turn_count ?? 0) > 0 ||
      unread.size > 0
    ) {
      continue
    }
    answers += 1
    if (answers === 1) {
      send(
        "Use the Bash tool in the foreground to run exactly " +
          `\`curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:${port}/\`. ` +
          "Reply with the status code only.",
      )
    } else if (answers === 2) {
      stopping = true
      if (tasks.length === 0) close()
      for (const id of tasks) void running.stopTask(id)
    }
  }
  clearTimeout(timer)
  const last = messages.findLast((m) => m.type === "result")
  totalCost += last?.type === "result" ? last.total_cost_usd : 0
  write([{ name: "live-query", messages }])
}

// 12. A task turn (runner issue 16): a shell in the background ends a few
// seconds after the result, and Claude Code starts a turn of its own with a
// model call. No message comes. The input stays open until the result of
// that turn, as the runner's Claude driver keeps it open for a live task.
// No perTaskStopAffordance, as the driver.
async function recordTaskTurn(): Promise<void> {
  let own = false
  const messages = await runStream(
    "Use the Bash tool with run_in_background: true to run exactly " +
      "`sleep 3; echo done`. Do not wait for it and do not check it. " +
      "Reply with the single word started. When it ends, reply with the " +
      "single word finished, with no tool call.",
    options({ tools: ["Bash"], hooks: allowAll }),
    (message) => {
      if (message.type !== "result") return
      if (message.origin?.kind === "task-notification") own = true
    },
    () => own,
  )
  if (!own) throw new Error("task-turn: Claude Code started no task turn")
  write([{ name: "task-turn", messages }])
}

/** An invented thread of the stand-in runner of `thread-list`. */
function threadSummary(
  id: string,
  title: string,
  parent?: string,
): ThreadSummary {
  return {
    id,
    runner: "runner-1",
    title,
    state: "idle",
    needsYou: false,
    place: { folder: "/home/user/agent" },
    provider: "claude",
    model,
    ...(parent === undefined ? {} : { parent }),
    firstAt: 1_767_225_600_000,
    lastAt: 1_767_229_200_000,
    seq: 12,
    archived: false,
  }
}

// 7. A thread tool of the runner: the tool server of `runner/mcp/` with the
// bearer token of one thread, in the MCP config that the Claude driver gives
// (tools for threads spec, section 5.4). The runner is a stand-in with two
// invented threads.
/** A part of the stand-in runner that this recording never calls. */
function refused(): Promise<never> {
  return Promise.reject(new Error("Not in this recording."))
}

async function recordThreadList(): Promise<void> {
  const caller = inventedUuid(101)
  const threads = [
    threadSummary(caller, "Plan the release"),
    threadSummary(inventedUuid(102), "Fix the login bug", caller),
  ]
  const registry = makeTokenRegistry()
  const server = startToolServer({
    registry,
    tools: threadTools,
    instructions: toolInstructions,
    log: () => {},
  })
  const turn = new AbortController()
  server.bind({
    id: "runner-1",
    threads: () => threads,
    state: () => null,
    log: () => null,
    startsLater: () => false,
    search: () => ({ hits: [], more: false }),
    command: refused,
    driver: () => null,
    modeOf: () => null,
    ask: refused,
    watch: () => () => {},
    pulls: null,
    shows: {
      folders: refused,
      put: refused,
      discard: refused,
      record: refused,
    },
    automations: {
      api: {
        list: refused,
        read: refused,
        settings: refused,
        create: refused,
        change: refused,
        act: refused,
        remove: refused,
      },
      reaches: () => false,
      record: refused,
    },
    note: async () => false,
    quiet: async () => false,
    repositories: {
      list: () => [],
      trusted: () => ({ kind: "untrusted" }),
    },
    children: makeChildren({
      threads: () => threads,
      log: () => null,
      command: refused,
      hasReceipt: () => false,
      startsLater: () => false,
    }),
    caller: (thread) =>
      !turn.signal.aborted
        ? {
            thread,
            signal: turn.signal,
            turn: "turn-1",
            mode: "default",
            modes: claudeModes,
            parent: null,
            asked: null,
            automation: null,
          }
        : null,
  })
  const access = server.access(caller)
  const headers = { Authorization: `Bearer ${access.token}` }
  try {
    const messages = await run(
      'Call the tool mcp__thread__list with the scope "all". Then reply with the title of each thread, one per line.',
      options({
        mcpServers: {
          thread: { type: "http", url: access.urls.thread, headers },
          pr: { type: "http", url: access.urls.pr, headers },
        },
        mcpServersDelivery: "initialize",
        allowedTools: ["mcp__thread__*", "mcp__pr__*"],
      }),
      [access.token],
    )
    write([{ name: "thread-list", messages }], cwd, [access.token])
  } finally {
    turn.abort()
    await server.stop()
  }
}

/**
 * Joins the input deltas of each tool call block into its first delta, and
 * leaves the others empty. The scrubber maps each whole UUID, and a thread
 * id that the stream splits across deltas would keep its real parts.
 */
function joinInputDeltas(messages: SDKMessage[]): SDKMessage[] {
  type Delta = { delta: { type: string; partial_json: string } }
  let first = new Map<number, Delta>()
  return messages.map((message) => {
    if (message.type !== "stream_event") return message
    const event = structuredClone(message.event) as {
      type: string
      index?: number
    } & Partial<Delta>
    if (event.type === "message_start") first = new Map()
    if (
      event.type !== "content_block_delta" ||
      event.delta?.type !== "input_json_delta" ||
      event.index === undefined
    ) {
      return message
    }
    const head = first.get(event.index)
    if (head === undefined) {
      first.set(event.index, event as Delta)
    } else {
      head.delta.partial_json += event.delta.partial_json
      event.delta.partial_json = ""
    }
    return { ...message, event } as SDKMessage
  })
}

// 8. The child thread tools on a real runner core (tools for threads spec,
// section 5.6). The parent is this query, with the token of a thread of the
// core whose own fake turn stands still. Each child runs on the fake driver,
// and ends with a short answer once the wait of the parent watches it.
async function recordChildThreads(): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), "record-runner-"))
  const registry = makeTokenRegistry()
  const server = startToolServer({
    registry,
    tools: threadTools,
    instructions: toolInstructions,
    log: () => {},
  })
  const answers = [
    "The login bug is in the session check.",
    "All 12 tests pass.",
  ]
  const releases: (() => void)[] = []
  const core = startRunner({
    folder,
    keepAwake: { setTurns() {}, stop() {} },
    processes: {
      startedAt: async () => null,
      bootedAt: async () => 0,
      end: async () => {},
    },
    makeDriver({ sink }) {
      const index = releases.length
      const fake = makeFakeDriver({
        sink,
        script: () => ({
          steps: [{ kind: "hold" }],
          result: {
            ...stoppedResult,
            status: "success",
            subtype: "success",
            text: answers[index - 1] ?? null,
          },
        }),
      })
      releases.push(() => fake.release())
      return fake
    },
  })
  // The children end only once the wait watches them, so the wait waits.
  server.bind({
    ...core,
    watch(listener) {
      const stop = core.watch(listener)
      setTimeout(() => {
        for (const release of releases.slice(1)) release()
      }, 500)
      return stop
    },
  })
  const parent = randomUUID()
  await core.ready
  const created = await core.command({
    id: randomUUID(),
    thread: parent,
    type: "thread.create",
    runner: core.id,
    place: { folder: cwd },
    provider: "claude",
    model,
    permissionMode: "default",
    message: { id: randomUUID(), text: "The query stands in for this turn." },
  })
  if (created.state !== "accepted") throw new Error("no parent thread")
  const access = server.access(parent)
  const headers = { Authorization: `Bearer ${access.token}` }
  try {
    const messages = await run(
      'Call mcp__thread__start two times: the title "Find the bug" with the prompt "Find the login bug.", and the title "Run the tests" with the prompt "Run the tests.". Then call mcp__thread__wait once with both thread ids. Then reply with the answer of each child, one per line.',
      options({
        mcpServers: {
          thread: { type: "http", url: access.urls.thread, headers },
          pr: { type: "http", url: access.urls.pr, headers },
        },
        mcpServersDelivery: "initialize",
        allowedTools: ["mcp__thread__*", "mcp__pr__*"],
      }),
      [access.token],
    )
    write(
      [{ name: "child-threads", messages: joinInputDeltas(messages) }],
      cwd,
      [access.token],
    )
  } finally {
    releases[0]?.()
    await server.stop()
    await core.stop()
    rmSync(folder, { recursive: true, force: true })
  }
}

// 9. A reference to another thread (tools for threads spec 5.10, issue 10).
// Both threads live on a real runner core and run on the fake driver. The
// queue gives the parent's fake driver the owner's text with the reference
// block, and that text is the prompt of this query, with the token of the
// parent. The query must call `thread.read` with the id of the link.
async function recordThreadReference(): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), "record-runner-"))
  const registry = makeTokenRegistry()
  const server = startToolServer({
    registry,
    tools: threadTools,
    instructions: toolInstructions,
    log: () => {},
  })
  const prompts: string[] = []
  let releaseParent: (() => void) | undefined
  const core = startRunner({
    folder,
    keepAwake: { setTurns() {}, stop() {} },
    processes: {
      startedAt: async () => null,
      bootedAt: async () => 0,
      end: async () => {},
    },
    makeDriver({ sink }) {
      const index = prompts.length
      const fake = makeFakeDriver({
        sink,
        script: ({ text }) => {
          prompts.push(text)
          // The first thread ends with its answer. The parent stands still
          // while the query stands in for its turn.
          if (index === 0) {
            return {
              steps: [],
              result: {
                ...stoppedResult,
                status: "success",
                subtype: "success",
                text: "The session check skips the expiry date.",
              },
            }
          }
          return { steps: [{ kind: "hold" }], result: stoppedResult }
        },
      })
      if (index > 0) releaseParent = () => fake.release()
      return fake
    },
  })
  server.bind(core)
  const referenced = randomUUID()
  const parent = randomUUID()
  const create = (thread: string, text: string, title?: string) =>
    core.command({
      id: randomUUID(),
      thread,
      type: "thread.create",
      runner: core.id,
      place: { folder: cwd },
      provider: "claude",
      model,
      permissionMode: "default",
      ...(title === undefined ? {} : { title }),
      message: { id: randomUUID(), text },
    })
  await core.ready
  const first = await create(
    referenced,
    "Find the login bug.",
    "Fix the login bug",
  )
  if (first.state !== "accepted") throw new Error("no referenced thread")
  for (let i = 0; i < 100; i++) {
    const one = core.threads().find((summary) => summary.id === referenced)
    if (one?.state === "idle") break
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  const owner = `What did [Fix the login bug](${threadLinkPrefix}${referenced}) find? Reply in one line.`
  const created = await create(parent, owner)
  if (created.state !== "accepted") throw new Error("no parent thread")
  const prompt = prompts[1] ?? ""
  if (
    !prompt.includes(`(${referenced})]\nThis thread is reference material.`)
  ) {
    throw new Error("The driver got no reference block.")
  }
  const stored = core
    .log(parent)
    ?.map((entry) => entry.event)
    .find((event) => event.type === "user.message")
  if (stored?.type !== "user.message" || stored.text !== owner) {
    throw new Error("The stored message is not the owner's text.")
  }
  const access = server.access(parent)
  const headers = { Authorization: `Bearer ${access.token}` }
  try {
    const messages = await run(
      prompt,
      options({
        mcpServers: {
          thread: { type: "http", url: access.urls.thread, headers },
          pr: { type: "http", url: access.urls.pr, headers },
        },
        mcpServersDelivery: "initialize",
        allowedTools: ["mcp__thread__*", "mcp__pr__*"],
      }),
      [access.token],
    )
    const reads = messages.flatMap((message) =>
      message.type === "assistant"
        ? message.message.content.filter(
            (block) =>
              block.type === "tool_use" &&
              block.name === "mcp__thread__read" &&
              (block.input as { thread?: unknown }).thread === referenced,
          )
        : [],
    )
    if (reads.length === 0) {
      throw new Error("The query did not read the referenced thread.")
    }
    write(
      [{ name: "thread-reference", messages: joinInputDeltas(messages) }],
      cwd,
      [access.token],
    )
  } finally {
    releaseParent?.()
    await server.stop()
    await core.stop()
    rmSync(folder, { recursive: true, force: true })
  }
}

// 10. The pull request tools on a real GitHub repository (thread-tools
// issue 05): `pr.open` of a draft, `pr.read`, then `pr.update` with ready.
// RECORD_PR_REPOSITORY names a private scratch repository as owner/name.
// The script clones it, makes a branch with one commit, and at the end
// closes the pull request and deletes the branch. The runner core runs `gh`
// and git with the sign-in and the git credentials of this machine. The
// recording names the repository `acme/widgets`.
async function recordPrTools(): Promise<void> {
  const repository = process.env.RECORD_PR_REPOSITORY ?? ""
  if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repository)) {
    throw new Error(
      "Set RECORD_PR_REPOSITORY to owner/name of a scratch repository.",
    )
  }
  const folder = mkdtempSync(join(tmpdir(), "record-runner-"))
  const work = join(cwd, "widgets")
  const branch = `record-pr-tools-${randomUUID().slice(0, 8)}`
  const sh = (args: string[], at = cwd) => {
    const done = Bun.spawnSync(args, {
      cwd: at,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      stdout: "pipe",
      stderr: "pipe",
    })
    if (done.exitCode !== 0) {
      throw new Error(
        `${args.slice(0, 3).join(" ")} failed with ${done.exitCode}.`,
      )
    }
    return done.stdout.toString().trim()
  }
  sh(["gh", "repo", "clone", repository, work, "--", "--quiet"])
  sh(["git", "switch", "--quiet", "-c", branch], work)
  writeFileSync(join(work, `${branch}.md`), "A note of the recording.\n")
  sh(["git", "add", "."], work)
  sh(["git", "commit", "--quiet", "-m", "Add a note"], work)

  const registry = makeTokenRegistry()
  const server = startToolServer({
    registry,
    tools: threadTools,
    instructions: toolInstructions,
    log: () => {},
  })
  let release: (() => void) | undefined
  const core = startRunner({
    folder,
    keepAwake: { setTurns() {}, stop() {} },
    processes: {
      startedAt: async () => null,
      bootedAt: async () => 0,
      end: async () => {},
    },
    github: makeGithubClient({ dataFolder: folder }),
    makeDriver({ sink }) {
      const fake = makeFakeDriver({
        sink,
        script: () => ({ steps: [{ kind: "hold" }], result: stoppedResult }),
      })
      release = () => fake.release()
      return fake
    },
  })
  server.bind(core)
  const thread = randomUUID()
  await core.ready
  const created = await core.command({
    id: randomUUID(),
    thread,
    type: "thread.create",
    runner: core.id,
    place: { repository, folder: work },
    provider: "claude",
    model,
    permissionMode: "default",
    message: { id: randomUUID(), text: "The query stands in for this turn." },
  })
  if (created.state !== "accepted") throw new Error("no thread")
  const access = server.access(thread)
  const headers = { Authorization: `Bearer ${access.token}` }
  let number: number | null = null
  try {
    const messages = await run(
      'Call mcp__pr__open with the title "Add a note", the body "One note file." and draft true. Then call mcp__pr__read with no input. Then call mcp__pr__update with ready true. Then reply in one line with the number and the draft mark of the pull request.',
      options({
        mcpServers: {
          thread: { type: "http", url: access.urls.thread, headers },
          pr: { type: "http", url: access.urls.pr, headers },
        },
        mcpServersDelivery: "initialize",
        allowedTools: ["mcp__thread__*", "mcp__pr__*"],
      }),
      [access.token],
    )
    number = core.pulls?.rows(thread)[0]?.number ?? null
    const linked = core
      .log(thread)
      ?.map((entry) => entry.event)
      .find((event) => event.type === "pr.link")
    if (number === null || linked?.type !== "pr.link" || linked.by !== "open") {
      throw new Error("The query opened no pull request of the thread.")
    }
    const view = core.threads().find((one) => one.id === thread)
    console.log(
      `pull request #${number}: ${JSON.stringify(view?.pullRequests?.map((pr) => ({ state: pr.state, draft: pr.draft })))}`,
    )
    const scratch = { real: repository, invented: "acme/widgets" }
    write(
      [{ name: "pr-tools", messages: joinInputDeltas(messages) }],
      cwd,
      [access.token],
      [scratch, { ...scratch, real: repository.toLowerCase() }],
    )
  } finally {
    release?.()
    await server.stop()
    await core.stop()
    rmSync(folder, { recursive: true, force: true })
    // The scratch repository keeps no pull request and no branch of the run.
    if (number !== null) {
      sh([
        "gh",
        "pr",
        "close",
        String(number),
        "--repo",
        repository,
        "--delete-branch",
      ])
    } else {
      Bun.spawnSync(["git", "push", "--quiet", "origin", "--delete", branch], {
        cwd: work,
      })
    }
  }
}

const all: Record<string, () => Promise<void>> = {
  text: recordText,
  thinking: recordThinking,
  "tool-call": recordToolCall,
  "defer-allow": () => recordDefer("allow"),
  "defer-deny": () => recordDefer("deny"),
  "ask-two": () =>
    recordAsks(
      "ask-two",
      ["save_note", "send_mail"],
      [
        'mcp__demo__save_note with the title "trip" and the body "pack the tent"',
        'mcp__demo__send_mail to "crew@example.com" with the subject "trip"',
      ],
    ),
  "ask-three": () =>
    recordAsks(
      "ask-three",
      ["save_note", "send_mail", "add_event"],
      [
        'mcp__demo__save_note with the title "trip" and the body "pack the tent"',
        'mcp__demo__send_mail to "crew@example.com" with the subject "trip"',
        'mcp__demo__add_event with the title "trip" and the date "2026-12-05"',
      ],
    ),
  "error-max-turns": recordMaxTurns,
  "mirror-error": recordMirrorError,
  "structured-output": recordStructuredOutput,
  "steer-late": recordSteerLate,
  "steer-tool": recordSteerTool,
  "notice-prompt": recordNoticePrompt,
  "live-query": recordLiveQuery,
  "task-turn": recordTaskTurn,
  attachments: recordAttachments,
  "thread-list": recordThreadList,
  "child-threads": recordChildThreads,
  "thread-reference": recordThreadReference,
  "pr-tools": recordPrTools,
}

// The streams of one recording share the part of the name before the dot.
// The cwd of a recording comes from its system:init message.
function phase(name: string): number {
  const part = name.split(".")[1] ?? "start"
  if (part === "start") return 0
  if (part === "resume") return 1
  return Number(part.replace("resume-", ""))
}

function rescrub(folder: string): void {
  const groups = new Map<string, Stream[]>()
  for (const file of readdirSync(folder).toSorted()) {
    if (!file.endsWith(".jsonl")) continue
    const name = file.slice(0, -".jsonl".length)
    const group = name.split(".")[0] ?? name
    const messages = readFileSync(join(folder, file), "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as SDKMessage)
    groups.set(group, [...(groups.get(group) ?? []), { name, messages }])
  }
  for (const group of groups.values()) {
    // Scrub in the order of the recording, so the invented ids count up in
    // time: "resume-2" sorts before "resume" by name.
    const streams = group.toSorted((a, b) => phase(a.name) - phase(b.name))
    const init = streams[0]?.messages.find(
      (m) => m.type === "system" && m.subtype === "init",
    )
    if (!init || init.type !== "system" || init.subtype !== "init") {
      throw new Error("a raw recording has no system:init message")
    }
    write(streams, init.cwd)
  }
}

// Names after the flags pick a subset, to record one again after a failure.
const picked = process.argv
  .slice(2)
  .filter(
    (arg, i, args) => !arg.startsWith("--") && !args[i - 1]?.startsWith("--"),
  )
// `pr-tools` writes to a GitHub repository, so it runs only by its name.
const names =
  picked.length > 0
    ? picked
    : Object.keys(all).filter((name) => name !== "pr-tools")

mkdirSync(fixtureDir, { recursive: true })
if (rescrubDir) {
  rmSync(cwd, { recursive: true, force: true })
  rescrub(rescrubDir)
  process.exit(0)
}
try {
  for (const name of names) {
    const record = all[name]
    if (!record) throw new Error(`unknown recording: ${name}`)
    await record()
  }
} finally {
  rmSync(cwd, { recursive: true, force: true })
  console.log(`queries: ${queries}, total_cost_usd: ${totalCost.toFixed(6)}`)
}
