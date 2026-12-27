// Takes tapes of real runs from a service, which the fake service plays again
// (platform/runtime/tape-runner.ts). It only reads: GET /api/runs and the run
// streams.
//
//   bun run tape record <runId> [--out <file>]
//       The tape of one run. A run that has ended gives its log, with the
//       deltas rebuilt from its steps. A live run is followed to its end,
//       with its real deltas from the moment the recording joined.
//   bun run tape watch [--agent <id>] [--dir <dir>]
//       Records each run that starts from now on, until Ctrl-C.
//   bun run tape scrub <in> <out>
//       Writes a copy whose texts are filler, for a fixture in git.
//
// TILLER_URL names the service. Each request carries the runs token, as for
// `tiller runs` (docs/host.md): the one in the file of TILLER_RUNS_TOKEN_FILE,
// else RUNS_API_TOKEN, from the env file of the service. A tape holds the real
// text of the run: commands, files and answers. Keep it out of git. The
// default folder, tapes/, is in .gitignore. Only a scrubbed tape goes in.
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { parseArgs } from "node:util"

import {
  isDeltaBody,
  parseTape,
  scrubTape,
  serializeTape,
  synthesizeDeltas,
  type Tape,
  type TapeBody,
  type TapeEvent,
} from "../platform/runtime/tape-runner"
import {
  hostToken,
  missingRunsToken,
  serviceUrl,
} from "../platform/service-address"

const usage = `Usage:
  bun run tape record <runId> [--out <file>]
  bun run tape watch [--agent <id>] [--dir <dir>]
  bun run tape scrub <in> <out>`

const defaultDir = join(import.meta.dir, "..", "tapes")

type Service = { url: string; headers: Record<string, string> }

async function service(): Promise<Service> {
  const address = serviceUrl(process.env)
  if ("error" in address) throw new Error(address.error)
  // Since the sign-in, the service proves each request, from loopback too
  // (sign-in spec 5.13).
  const tokenFile = process.env.TILLER_RUNS_TOKEN_FILE ?? ""
  let token = hostToken(process.env, "RUNS_API_TOKEN")
  if (tokenFile !== "") {
    token = (await readFile(tokenFile, "utf8")).trim()
    if (token === "") {
      throw new Error(
        `TILLER_RUNS_TOKEN_FILE names an empty file: ${tokenFile}`,
      )
    }
  }
  if (token === undefined) throw new Error(missingRunsToken)
  return { url: address.url, headers: { authorization: `Bearer ${token}` } }
}

type Frame = { event: string; data: string; arrived: number }

/** The frames of a server-sent event stream, with the time each arrived. */
async function* frames(response: Response): AsyncGenerator<Frame> {
  if (response.body === null) return
  const decoder = new TextDecoder()
  let buffer = ""
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true })
    const arrived = Date.now()
    let end = buffer.indexOf("\n\n")
    while (end !== -1) {
      const block = buffer.slice(0, end)
      buffer = buffer.slice(end + 2)
      end = buffer.indexOf("\n\n")
      let event = "message"
      const data: string[] = []
      for (const line of block.split("\n")) {
        if (line.startsWith("event: ")) event = line.slice(7)
        else if (line.startsWith("data: ")) data.push(line.slice(6))
      }
      if (data.length > 0) yield { event, data: data.join("\n"), arrived }
    }
  }
}

// The fields that the service adds to an event as it sends it (see
// chat/protocol/stream.ts). The fake service adds them again.
function body(data: Record<string, unknown>): TapeBody {
  const copy = { ...data }
  delete copy.seq
  delete copy.loggedAt
  delete copy.snapshot
  if (copy.type === "step.start") delete copy.output
  if (copy.type === "tool.input") delete copy.limitSec
  if (isDeltaBody(copy as TapeBody)) copy.stored = false
  return copy as TapeBody
}

const NOT_EVENTS = new Set(["clock", "session", "snapshot", "live", "reset"])

/** Records one run to its end, and returns its tape. */
async function recordRun(svc: Service, runId: string): Promise<Tape> {
  const runResponse = await fetch(
    `${svc.url}/api/runs/${encodeURIComponent(runId)}`,
    { headers: svc.headers },
  )
  if (!runResponse.ok) {
    throw new Error(`GET /api/runs/${runId} answered ${runResponse.status}.`)
  }
  const { run } = (await runResponse.json()) as { run: { agentId: string } }
  const response = await fetch(
    `${svc.url}/api/runs/${encodeURIComponent(runId)}/events`,
    { headers: { ...svc.headers, accept: "text/event-stream" } },
  )
  if (!response.ok) {
    throw new Error(`The stream of ${runId} answered ${response.status}.`)
  }
  // The clock of the service minus the clock here, from the first frame, so
  // a delta that arrived here gets a time on the clock of the logged events.
  let offset = 0
  let recorded = 0
  const timed: { at: number; event: TapeBody }[] = []
  for await (const frame of frames(response)) {
    if (frame.event === "end") break
    const data = JSON.parse(frame.data) as Record<string, unknown>
    if (frame.event === "clock") {
      offset = Number(data.now) - frame.arrived
      continue
    }
    if (NOT_EVENTS.has(frame.event)) continue
    const event = body(data)
    const at =
      typeof data.loggedAt === "number" ? data.loggedAt : frame.arrived + offset
    if (isDeltaBody(event)) recorded += 1
    timed.push({ at, event })
  }
  const first = timed[0]?.at ?? 0
  const events: TapeEvent[] = timed.map(({ at, event }) => ({
    at: at - first,
    event,
  }))
  const withDeltas = synthesizeDeltas(events)
  const synthesized = withDeltas.length - events.length
  return {
    header: {
      tape: 1,
      runId,
      agentId: run.agentId,
      deltas:
        recorded === 0
          ? "synthesized"
          : synthesized === 0
            ? "recorded"
            : "mixed",
      scrubbed: false,
    },
    events: withDeltas,
  }
}

async function save(path: string, tape: Tape): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, serializeTape(tape))
  const secs = ((tape.events.at(-1)?.at ?? 0) / 1000).toFixed(1)
  console.log(
    `Wrote ${path}: ${tape.events.length} events over ${secs}s, deltas ${tape.header.deltas}.`,
  )
}

async function record(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: { out: { type: "string" } },
    allowPositionals: true,
  })
  const [runId] = positionals
  if (runId === undefined) throw new Error(usage)
  const tape = await recordRun(await service(), runId)
  await save(
    values.out ??
      join(defaultDir, `${tape.header.agentId}-${runId.slice(0, 8)}.tape`),
    tape,
  )
}

type ListedRun = { id: string; agentId: string; state: string }

async function watch(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: { agent: { type: "string" }, dir: { type: "string" } },
  })
  const svc = await service()
  const dir = values.dir ?? defaultDir
  const seen = new Set<string>()
  const list = async (): Promise<ListedRun[]> => {
    const response = await fetch(`${svc.url}/api/runs?limit=20`, {
      headers: svc.headers,
    })
    if (!response.ok)
      throw new Error(`GET /api/runs answered ${response.status}.`)
    return ((await response.json()) as { runs: ListedRun[] }).runs
  }
  // The runs that exist now are not new.
  for (const run of await list()) seen.add(run.id)
  console.log(
    `Watching for new runs${values.agent ? ` of ${values.agent}` : ""}. Ctrl-C stops.`,
  )
  for (;;) {
    for (const run of await list().catch(() => [])) {
      if (seen.has(run.id)) continue
      if (values.agent !== undefined && run.agentId !== values.agent) continue
      seen.add(run.id)
      console.log(`${run.id}: ${run.agentId} started, recording`)
      void recordRun(svc, run.id).then(
        (tape) =>
          save(join(dir, `${run.agentId}-${run.id.slice(0, 8)}.tape`), tape),
        (error: unknown) =>
          console.error(
            `${run.id}: ${error instanceof Error ? error.message : String(error)}`,
          ),
      )
    }
    await new Promise((resolve) => setTimeout(resolve, 2000))
  }
}

async function scrub(args: string[]): Promise<void> {
  const [from, to] = args
  if (from === undefined || to === undefined) throw new Error(usage)
  const tape = parseTape(await readFile(from, "utf8"))
  await save(to, scrubTape(tape))
}

const [command, ...rest] = process.argv.slice(2)
try {
  if (command === "record") await record(rest)
  else if (command === "watch") await watch(rest)
  else if (command === "scrub") await scrub(rest)
  else {
    console.error(usage)
    process.exit(1)
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
}
