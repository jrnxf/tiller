// The page side of the diagram worker (diagram-worker.ts): one worker, one
// diagram at a time, and an end to each one that takes too long. The worker
// starts with the first diagram that comes near the view, so a thread with no
// diagram loads no Mermaid code.

import type {
  DiagramAnswer,
  DiagramColors,
  DiagramFault,
  DiagramRequest,
} from "./diagram-worker"

export type DrawnDiagram = {
  svg: string
  width: number
  height: number
}

export type DiagramResult =
  | { drawn: DrawnDiagram }
  /** `offline`: the code of the worker did not load. */
  | { fault: DiagramFault | "offline" }

/** The time that one diagram gets, from the moment that the worker is ready. */
const DRAW_MS = 2000
// A page that was busy itself can see the timer before an answer that waits.
const GRACE_MS = 50
/** The time that the code of the worker gets to load. */
const LOAD_MS = 20_000
/** The worker ends after this time with no diagram. */
const IDLE_MS = 30_000
/** The longest side of a diagram, in px. */
const MAX_SIDE = 20_000
/** The characters of SVG that stay in memory for a return to a thread. */
const MAX_KEPT = 8_000_000

type Job = {
  key: string
  request: DiagramRequest
  /** Who still waits. A job that nobody waits for does not start. */
  waiting: number
  done: (result: DiagramResult) => void
  result: Promise<DiagramResult>
}

const drawings = new Map<string, DrawnDiagram>()
let keptLength = 0
// What the code of a diagram gave in this session, in any theme: its size, so
// a return to a thread moves nothing, or its fault, so it is not tried again.
const sizes = new Map<string, { width: number; height: number }>()
const faults = new Map<string, DiagramFault>()

const keyOf = (code: string, colors: DiagramColors) =>
  `${JSON.stringify(colors)}\n${code}`

/** What the page knows of a diagram before it draws. */
export function knownDiagram(code: string, colors: DiagramColors) {
  return {
    drawn: drawings.get(keyOf(code, colors)) ?? null,
    size: sizes.get(code) ?? null,
    fault: faults.get(code) ?? null,
  }
}

function keep(key: string, code: string, drawn: DrawnDiagram) {
  drawings.set(key, drawn)
  sizes.set(code, { width: drawn.width, height: drawn.height })
  keptLength += drawn.svg.length
  for (const [oldest, { svg }] of drawings) {
    if (keptLength <= MAX_KEPT || oldest === key) break
    drawings.delete(oldest)
    keptLength -= svg.length
  }
}

const isSide = (value: unknown): value is number =>
  typeof value === "number" && value >= 1 && value <= MAX_SIDE

/**
 * The result in an answer of the worker, or null for a message that is not
 * the answer to `id`. The worker holds the text of an agent, so its answer is
 * not trusted: a size that is no number or out of bounds draws nothing.
 */
export function readAnswer(data: unknown, id: number): DiagramResult | null {
  if (typeof data !== "object" || data === null) return null
  const answer = data as Partial<Record<string, unknown>>
  if (answer.id !== id) return null
  if (answer.type === "failed") {
    return { fault: answer.fault === "large" ? "large" : "invalid" }
  }
  if (answer.type !== "drawn" || typeof answer.svg !== "string") return null
  const { svg, width, height } = answer
  return isSide(width) && isSide(height)
    ? { drawn: { svg, width, height } }
    : { fault: "large" }
}

const queue: Job[] = []
let current: Job | null = null
let worker: Worker | null = null
let ready = false
let timer: ReturnType<typeof setTimeout> | undefined
let lastId = 0

function after(ms: number, run: () => void) {
  clearTimeout(timer)
  timer = setTimeout(run, ms)
}

function endWorker() {
  clearTimeout(timer)
  worker?.terminate()
  worker = null
  ready = false
}

function finish(result: DiagramResult) {
  clearTimeout(timer)
  const job = current
  current = null
  if (job !== null) {
    const { code } = job.request
    if ("drawn" in result) keep(job.key, code, result.drawn)
    else if (result.fault !== "offline") faults.set(code, result.fault)
    job.done(result)
  }
  next()
}

function start(): Worker {
  const started = new Worker(new URL("./diagram-worker.ts", import.meta.url), {
    type: "module",
    name: "diagram",
  })
  started.addEventListener("message", (event: MessageEvent<DiagramAnswer>) => {
    if (started !== worker) return
    if (!ready) {
      if (event.data?.type !== "ready") return
      ready = true
      send()
      return
    }
    const result =
      current === null ? null : readAnswer(event.data, current.request.id)
    if (result !== null) finish(result)
  })
  started.addEventListener("error", (event) => {
    if (started !== worker) return
    event.preventDefault()
    const loaded = ready
    endWorker()
    finish({ fault: loaded ? "invalid" : "offline" })
  })
  after(LOAD_MS, () => {
    endWorker()
    finish({ fault: "offline" })
  })
  return started
}

function send() {
  if (worker === null || current === null) return
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker has no origin argument
  worker.postMessage(current.request)
  after(DRAW_MS, () =>
    after(GRACE_MS, () => {
      // The only way to stop code that does not end.
      endWorker()
      finish({ fault: "large" })
    }),
  )
}

function next() {
  if (current !== null) return
  current = queue.shift() ?? null
  if (current === null) {
    if (worker !== null) after(IDLE_MS, endWorker)
    return
  }
  if (worker === null) worker = start()
  else send()
}

/**
 * Draws a diagram, after those that came before it. It never rejects. A
 * signal that ends before the diagram starts takes it out of the queue, and
 * then the promise stays open.
 */
export function drawDiagram(
  code: string,
  colors: DiagramColors,
  signal: AbortSignal,
): Promise<DiagramResult> {
  const key = keyOf(code, colors)
  const drawn = drawings.get(key)
  if (drawn !== undefined) return Promise.resolve({ drawn })
  const fault = faults.get(code)
  if (fault !== undefined) return Promise.resolve({ fault })
  let job =
    current?.key === key ? current : queue.find((one) => one.key === key)
  if (job === undefined) {
    const { promise, resolve } = Promise.withResolvers<DiagramResult>()
    lastId += 1
    job = {
      key,
      request: { id: lastId, code, colors },
      waiting: 0,
      done: resolve,
      result: promise,
    }
    queue.push(job)
  }
  const joined = job
  joined.waiting += 1
  signal.addEventListener("abort", () => {
    joined.waiting -= 1
    const at = queue.indexOf(joined)
    if (joined.waiting === 0 && at !== -1) queue.splice(at, 1)
  })
  next()
  return joined.result
}
