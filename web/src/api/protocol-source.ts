// The thread sources of the page that speak the thread protocol. The desktop
// shell reads its runner through the bridge. A dev or test build serves the
// fake source in the page as the runner (`./thread-sources.ts` picks, for
// the list too). A page from the door of a runner reads that runner at its
// own origin. Another production build in the browser has no runner. The hub
// source reads the copy of the hub (hub copy spec 5.12): the browser at its
// own origin with the cookie, the shell through `app://app/hub` once it is
// paired. Each machine that the owner added has a client of its own.
import { NoAnswer } from "@jrnxf/tiller/chat/client"
import { queryOptions, useQuery, type QueryClient } from "@tanstack/react-query"

import { APP_ORIGIN, HUB_BRIDGE_PATH } from "../../../desktop/contract"
import { atDoor, shell } from "../lib/shell"
import { HOME, otherMachines, type OtherMachine } from "./other-machines"
import { outboxAt, sendLater } from "./outbox"
import {
  makeProtocolClient,
  ProtocolError,
  type ProtocolClient,
} from "./protocol-client"
import { shellMachines } from "./shell-machines"
import {
  appThreadList,
  fakeSource,
  sendTo,
  toBridge,
  toDoor,
} from "./thread-sources"

import type { ListThread } from "@jrnxf/tiller/chat/client"
import type {
  Command,
  CommandAnswer,
  ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"

import type { RunnerFolder } from "./workspace-view"

/** The most time that a command which cannot wait takes. */
const NOW_MS = 15_000
/** The same, for a machine that the thread list lost. */
const AWAY_MS = 3000

/**
 * Sends a command once. A message or a new thread that got no answer can be on
 * the machine: the bridge gives the same 503 for a connection that dropped
 * before the send and after it. `NoAnswer` then tells the sender to keep the
 * id, because the runner takes each id once.
 */
export async function sendOnce(
  client: Pick<ProtocolClient, "command">,
  command: Command,
): Promise<CommandAnswer> {
  try {
    return await client.command(command)
  } catch (error) {
    if (command.type !== "message.send" && command.type !== "thread.create") {
      throw error
    }
    // The machine said no. A 499 is a request that ended with no answer.
    if (
      error instanceof ProtocolError &&
      error.status < 500 &&
      error.status !== 499
    ) {
      throw error
    }
    throw new NoAnswer()
  }
}

/**
 * Sends a command that is true only now: a Stop, an answer to a card, a pick,
 * a git step. Hours late, it would act on something else. So it never waits,
 * and the owner hears at once that the machine does not answer.
 */
async function sendNow(
  key: string,
  send: (request: Request) => Promise<Response>,
  command: Command,
): Promise<CommandAnswer> {
  const source = appThreadList()
    .snapshot()
    .sources.find(({ config }) => config.key === key)
  const ms = source?.connection === "retrying" ? AWAY_MS : NOW_MS
  // The end of the time ends the request too, so it does not land later.
  const signal = AbortSignal.timeout(ms)
  try {
    const client = makeProtocolClient((request) =>
      send(new Request(request, { signal })),
    )
    return await sendOnce(client, command)
  } catch (error) {
    if (error instanceof ProtocolError || error instanceof NoAnswer) throw error
    const name = source?.info?.name ?? "The machine"
    throw new Error(`${name} did not answer. Try again when it is back.`, {
      cause: error,
    })
  }
}

/**
 * The client of a machine at its door: the home, or another machine of this
 * device. The door gives the folders and the
 * providers in one answer with no secret in it (no argument of an agent, no
 * step of a setup script), and has no path of the Mac app for them.
 */
function doorClient(
  key: string,
  send: (request: Request) => Promise<Response>,
): ProtocolClient {
  const client = makeProtocolClient(send, { keepalive: true })
  return {
    ...client,
    command: (command) => {
      const outbox = outboxAt(key)
      return outbox !== null &&
        (command.type === "message.send" || command.type === "thread.create")
        ? sendLater(key, outbox, command)
        : sendNow(key, send, command)
    },
    providers: async () => (await client.newThreadFacts(null))?.providers ?? [],
    repositories: async () =>
      (await client.newThreadFacts(null))?.repositories ?? null,
  }
}

let loading: Promise<ProtocolClient | null> | null = null

async function load(): Promise<ProtocolClient | null> {
  if (shell) {
    const client = makeProtocolClient(toBridge)
    return { ...client, command: (command) => sendOnce(client, command) }
  }
  if (atDoor) return doorClient(HOME, toDoor)
  // Vite makes this false in a production build, so the import and the fake
  // source leave the bundle (the package check proves it).
  if (import.meta.env.DEV) {
    const source = await fakeSource()
    return makeProtocolClient((request) => source.fetch(request))
  }
  return null
}

/**
 * True when the page has a protocol source: the shell, the door of a runner,
 * or a dev build. It answers at once, so a pending page can take the shape of
 * the page that will open.
 */
export function hasProtocolSource(): boolean {
  return Boolean(shell) || atDoor || import.meta.env.DEV
}

/** The protocol source of the page, or null. It loads once. */
export function protocolClient(): Promise<ProtocolClient | null> {
  loading ??= load()
  return loading
}

const otherClients = new WeakMap<OtherMachine, ProtocolClient>()

/** The client of another machine of this device. Null: it is not added. */
export function otherClient(key: string): ProtocolClient | null {
  const machine = otherMachines.at(key)
  if (machine === null) return null
  const held = otherClients.get(machine)
  if (held !== undefined) return held
  const client = doorClient(key, sendTo(machine.origin, machine.fetch))
  otherClients.set(machine, client)
  return client
}

/** The client of a machine, by the key of its source. */
export const machineClient = (key: string): Promise<ProtocolClient | null> =>
  key === HOME ? protocolClient() : Promise.resolve(otherClient(key))

/** The source and its id, for the place pill ("This Mac"). */
export const protocolInfoQuery = queryOptions({
  queryKey: ["protocol", "info"],
  queryFn: async () => {
    const client = await protocolClient()
    return client === null ? null : client.info()
  },
  staleTime: Infinity,
})

/**
 * The summaries of the threads of the protocol source. The list leaves
 * archived threads out (protocol 5.21).
 */
export const protocolThreadsQuery = queryOptions({
  queryKey: ["protocol", "threads"],
  queryFn: async () => {
    const client = await protocolClient()
    return client === null ? [] : client.threads()
  },
})

/**
 * The providers of the protocol source (`GET /v1/providers`): if each one is
 * ready, and why not. The new thread screen and "This Mac" of Usage read it.
 */
export const protocolProvidersQuery = queryOptions({
  queryKey: ["protocol", "providers"],
  queryFn: async () => {
    const client = await protocolClient()
    return client === null ? [] : client.providers()
  },
})

/**
 * The repository list of the protocol source, with its trust marks
 * (`GET /v1/repositories`). Null for a source with no list. The new thread
 * page reads it for the trust step, and again after each mark.
 */
export const protocolRepositoriesQuery = queryOptions({
  queryKey: ["protocol", "repositories"],
  queryFn: async () => {
    const client = await protocolClient()
    return client === null ? null : client.repositories()
  },
})

/**
 * The folders of the runner's list that are on the Mac. Null: the source
 * has no list (a browser app, or a runner older than runner issue 12), or
 * the first read failed. The list only adds rows, so a failed first read
 * shows the screen without them at once, with no retry, instead of a
 * skeleton. A failed read again (after "Trust and add") keeps the last
 * rows: the caller shows the failure.
 */
export function useRunnerFolders(): RunnerFolder[] | null | undefined {
  const { data, isError } = useQuery({
    ...protocolRepositoriesQuery,
    enabled: hasProtocolSource(),
    retry: false,
    select: (rows) =>
      rows === null
        ? null
        : rows
            .filter((row) => row.exists)
            .map((row) => ({ folder: row.folder, repository: row.repository })),
  })
  if (!hasProtocolSource()) return null
  return isError && data === undefined ? null : data
}

/** The archived threads of the protocol source (`archived=only`). */
export const protocolArchivedThreadsQuery = queryOptions({
  queryKey: ["protocol", "threads", "archived"],
  queryFn: async () => {
    const client = await protocolClient()
    return client === null ? [] : client.threads("only")
  },
})

/**
 * Whether the runner source holds a thread: `held`, `missing`, or `down`
 * when its list does not answer. The browser counts `down` as missing.
 */
async function runnerHolds(
  queries: QueryClient,
  threadId: string,
): Promise<"held" | "missing" | "down"> {
  // The thread list of the window follows the runner, so it holds each
  // thread of the source that it has read. A thread that it holds needs no
  // read: with 10,000 threads, the whole list is 6 MB, and its read and
  // parse held each thread open for about 1s at 4x CPU slowdown.
  const listed = appThreadList()
    .snapshot()
    .all.some(
      (thread) => thread.source === HOME && thread.summary.id === threadId,
    )
  if (listed) return "held"
  try {
    // A fresh list, so a thread that started since the last list counts.
    // In the browser, a source that fails does not hold the thread, and the
    // read has no retry: the hub is next.
    const fresh = { staleTime: 0, retry: false } as const
    const threads = await queries.fetchQuery({
      ...protocolThreadsQuery,
      ...fresh,
    })
    if (threads.some((thread) => thread.id === threadId)) return "held"
    // The list leaves archived threads out: the Archived view opens them.
    const archived = await queries.fetchQuery({
      ...protocolArchivedThreadsQuery,
      ...fresh,
    })
    return archived.some((thread) => thread.id === threadId)
      ? "held"
      : "missing"
  } catch {
    // In the shell and at the door, a runner that is down shows its state in
    // the thread view, which reads the thread again when it answers, not "No
    // such thread" (desktop shell spec 5.5).
    return shell || atDoor ? "down" : "missing"
  }
}

/**
 * The base URL of the hub source, or null in a shell with no pairing and in
 * a page from the door of a runner. The same base as the hub source of the thread list (`./thread-sources.ts`).
 */
export async function hubBase(): Promise<string | null> {
  if (atDoor) return null
  if (shell === undefined) return window.location.origin
  const hub = await shell.getHub().catch(() => undefined)
  return hub?.state === "paired" ? `${APP_ORIGIN}${HUB_BRIDGE_PATH}` : null
}

const hubClients = new Map<string, ProtocolClient>()

/**
 * The client of the hub source: the copy of each runner on the hub (hub
 * copy spec 5.7), or null in a shell with no pairing. A thread of the hub
 * reads its tail and its history pages here, and sends its commands to the
 * mailbox of the hub.
 */
export async function hubClient(): Promise<ProtocolClient | null> {
  const base = await hubBase()
  if (base === null) return null
  const held = hubClients.get(base)
  if (held !== undefined) return held
  const client = makeProtocolClient(sendTo(base))
  hubClients.set(base, client)
  return client
}

/** The client of the source of a row of the thread list. */
export function sourceClient(
  thread: Pick<ListThread, "source" | "sourceKind">,
): Promise<ProtocolClient | null> {
  return thread.sourceKind === "hub"
    ? hubClient()
    : machineClient(thread.source)
}

/** The summaries of the copy of the hub, as the route reads them. */
export const hubThreadsQuery = queryOptions({
  queryKey: ["hub", "threads"],
  queryFn: async () => {
    const client = await hubClient()
    return client === null ? [] : client.threads()
  },
})

/** The archived summaries of the copy of the hub (`archived=only`). */
export const hubArchivedThreadsQuery = queryOptions({
  queryKey: ["hub", "threads", "archived"],
  queryFn: async () => {
    const client = await hubClient()
    return client === null ? [] : client.threads("only")
  },
})

/**
 * The summary of a thread in the copy of the hub, or null. In the shell, a
 * hub that fails holds none. In the browser it is the only source, so its
 * failure throws: a page that says "No thread has this id." would be wrong.
 */
async function hubHolds(
  queries: QueryClient,
  threadId: string,
): Promise<ThreadSummary | null> {
  try {
    const fresh = { staleTime: 0, retry: false } as const
    const threads = await queries.fetchQuery({ ...hubThreadsQuery, ...fresh })
    const found = threads.find((thread) => thread.id === threadId)
    if (found !== undefined) return found
    const archived = await queries.fetchQuery({
      ...hubArchivedThreadsQuery,
      ...fresh,
    })
    const old = archived.find((thread) => thread.id === threadId)
    if (old !== undefined) return old
    // A thread past the first page of the lists, or one that waits for its
    // Mac: no list names it.
    return (await (await hubClient())?.summary(threadId)) ?? null
  } catch (error) {
    if (shell === undefined) throw error
    return null
  }
}

/**
 * The id of the runner of this Mac, from the thread list or the info that
 * the page read last, or null while the runner never answered.
 */
function ownRunnerId(queries: QueryClient): string | null {
  const runner = appThreadList()
    .snapshot()
    .sources.find((source) => source.config.kind === "runner")
  return (
    runner?.info?.id ??
    queries.getQueryData(protocolInfoQuery.queryKey)?.id ??
    null
  )
}

/** The source that opens a thread in the thread view. */
export type ThreadSource = {
  kind: "runner" | "hub"
  /** The key of its source in the thread list. */
  machine: string
  client: ProtocolClient
  /** The summary that found it, for a thread that no list names. */
  summary?: ThreadSummary
}

async function runnerSource(): Promise<ThreadSource | null> {
  const client = await protocolClient()
  return client === null ? null : { kind: "runner", machine: HOME, client }
}

/** The source of a machine that this page follows. */
export async function machineSource(key: string): Promise<ThreadSource | null> {
  const client = await machineClient(key)
  return client === null ? null : { kind: "runner", machine: key, client }
}

/**
 * A machine that is on says in this time whether it holds a thread. A silent
 * one holds the page back for no longer, as on the new thread page.
 */
const HOLDS_MS = 1000

async function otherHolds(
  client: ProtocolClient,
  threadId: string,
): Promise<ThreadSummary | null> {
  const late = new Promise<never>((_resolve, reject) => {
    setTimeout(() => reject(new Error("No answer.")), HOLDS_MS)
  })
  for (const archived of ["exclude", "only"] as const) {
    const threads = await Promise.race([client.threads(archived), late])
    const found = threads.find((thread) => thread.id === threadId)
    if (found !== undefined) return found
  }
  return null
}

/** What a machine says of a thread. `down`: it gave no answer. */
type Held = ThreadSource | "down" | null

/** Asks each other machine for a thread, all at once. */
const askOthers = (
  threadId: string,
): { key: string; runner: string; ask: Promise<Held> }[] => {
  const ask = async (key: string): Promise<Held> => {
    const source = await machineSource(key)
    if (source === null) return null
    try {
      const summary = await otherHolds(source.client, threadId)
      return summary === null ? null : { ...source, summary }
    } catch {
      return "down"
    }
  }
  return otherMachines
    .open()
    .map(({ key, runner }) => ({ key, runner, ask: ask(key) }))
}

/** The first one that holds the thread. No other one holds it back. */
const firstHolder = (
  asks: readonly Promise<Held>[],
): Promise<ThreadSource | null> =>
  Promise.any(
    asks.map(async (ask) => {
      const answer = await ask
      if (answer === null || answer === "down") throw new Error("Not here.")
      return answer
    }),
  ).catch(() => null)

/**
 * The machine of a thread that no list of the page names. Each one says
 * whether it holds it, and the first that does opens it: another one can be
 * off. With none, a machine that gave no answer can still hold it, so the
 * page then shows the state of that machine.
 */
async function doorSourceOf(
  queries: QueryClient,
  threadId: string,
): Promise<ThreadSource | null> {
  const home = async (): Promise<Held> => {
    const holds = await runnerHolds(queries, threadId)
    return holds === "held" ? runnerSource() : holds === "down" ? "down" : null
  }
  const asks = [{ key: HOME, ask: home() }, ...askOthers(threadId)]
  const found = await firstHolder(asks.map(({ ask }) => ask))
  if (found !== null) return found
  for (const { key, ask } of asks) {
    if ((await ask) === "down") return machineSource(key)
  }
  return null
}

async function hubSource(
  summary?: ThreadSummary,
): Promise<ThreadSource | null> {
  const client = await hubClient()
  if (client === null) return null
  return {
    kind: "hub",
    machine: "hub",
    client,
    ...(summary !== undefined && { summary }),
  }
}

/**
 * The source of a thread for the thread route, or null when none holds it.
 * The runner of this Mac wins for a thread that it holds, as in the list
 * (`chat/client/threads/join.ts`). Else the machine that the owner added and
 * that holds it opens it. Else the copy of the hub does: a thread of another
 * Mac, or of a Mac that is off (hub copy issue 15).
 *
 * In the shell, a thread of this Mac always opens from its runner, also
 * while the runner is down or starts: the view then shows the state of the
 * runner and reads the thread again when it answers (desktop shell spec
 * 5.5). A runner that is down keeps each thread that the hub does not hold,
 * and each thread at all while its id is not known yet.
 */
export async function threadSourceOf(
  queries: QueryClient,
  threadId: string,
): Promise<ThreadSource | null> {
  await shellMachines()
  // A row of the thread list already names its source: a tap opens it with
  // no read of the lists.
  const { all, archived } = appThreadList().snapshot()
  const row = [...all, ...archived].find(
    (thread) => thread.summary.id === threadId,
  )
  if (row?.sourceKind === "runner") {
    const source = await machineSource(row.source)
    if (source !== null) return source
  }
  if (atDoor) return doorSourceOf(queries, threadId)
  if (
    row?.sourceKind === "hub" &&
    row.summary.runner !== ownRunnerId(queries)
  ) {
    const source = await hubSource()
    if (source !== null) return source
  }
  // The runner first: a local thread does not wait on the hub.
  const runner = await runnerHolds(queries, threadId)
  if (runner === "held") return runnerSource()
  const own = ownRunnerId(queries)
  const others = askOthers(threadId)
  const copy = hubHolds(queries, threadId)
  /** The machine of the copy, when the app reads that machine itself. */
  const machineOf = (hub: ThreadSummary) =>
    others.find((one) => one.runner === hub.runner)
  const foreign = async (): Promise<Held> => {
    const hub = await copy
    if (hub === null || machineOf(hub) !== undefined) return null
    // A copy of a thread of this Mac opens from its runner, or it stays out,
    // as in the list, when its runner dropped it.
    const ours = own === null ? runner === "down" : hub.runner === own
    return ours ? null : hubSource(hub)
  }
  const found = await firstHolder([...others.map(({ ask }) => ask), foreign()])
  if (found !== null) return found
  const hub = await copy
  const machine = hub === null ? undefined : machineOf(hub)
  if (hub !== null && machine !== undefined) {
    // The machine gave no answer, so the copy is all that the app has. A
    // machine that answered has dropped the thread.
    return (await machine.ask) === "down" ? hubSource(hub) : null
  }
  if (runner === "down") return runnerSource()
  if (hub !== null) return null
  for (const { key, ask } of others) {
    if ((await ask) === "down") return machineSource(key)
  }
  return null
}
