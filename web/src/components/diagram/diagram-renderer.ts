// The page side of the diagram worker (diagram-worker.ts): one worker, one
// diagram at a time, and an end to each one that takes too long. The worker
// starts with the first diagram that comes near the view, so a thread with no
// diagram loads no Mermaid code.

import { diagramFile, diagramName } from "./diagram-image"

import type {
  DiagramAnswer,
  DiagramColors,
  DiagramFault,
  DiagramRequest,
} from "./diagram-worker"

export type DrawnDiagram = {
  /** Its code in its colors (`keyOf`). */
  key: string
  /** The `blob:` address of the image, for a diagram that holds the drawing. */
  url: string
  /** What a screen reader says. */
  name: string
  width: number
  height: number
  /** The characters of its SVG. */
  length: number
  /**
   * The loaded image. While it lives, an `<img>` with the same address shows
   * in the frame that mounts it. With none, the browser reads the file again,
   * and the place is blank for some frames.
   */
  image: HTMLImageElement
  /** The mounted diagrams that show it. */
  holders: number
  /** It left the memory, so its address ends with its last holder. */
  dropped: boolean
}

/** What the worker drew, before it is an image. */
type Drawing = { svg: string; width: number; height: number }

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
/** The longest SVG text. The worker has the same limit, and is not trusted. */
const MAX_SVG = 1_000_000
/** The characters of SVG that stay in memory for a return to a thread. */
const MAX_KEPT = 8_000_000
/** The most of them. Each image takes about 1 MB in Chromium, however small. */
const MAX_IMAGES = 100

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
// A time-out is not there: a slow moment of the machine can cause it.
const sizes = new Map<string, { width: number; height: number }>()
const faults = new Map<string, DiagramFault>()

export const keyOf = (code: string, colors: DiagramColors) =>
  `${JSON.stringify(colors)}\n${code}`

/** What the page knows of a diagram before it draws. */
export function knownDiagram(code: string, colors: DiagramColors) {
  return {
    drawn: drawings.get(keyOf(code, colors)) ?? null,
    size: sizes.get(code) ?? null,
    fault: faults.get(code) ?? null,
  }
}

function release(drawn: DrawnDiagram) {
  if (drawn.dropped && drawn.holders === 0) URL.revokeObjectURL(drawn.url)
}

/**
 * Keeps the address of `drawn` for a diagram that shows it, until the result
 * is called. The newest drawings never leave the memory, so there is time to
 * hold one that just came.
 */
export function holdDiagram(drawn: DrawnDiagram): () => void {
  drawn.holders += 1
  return () => {
    drawn.holders -= 1
    release(drawn)
  }
}

/** The image of a drawing, or null for an SVG that the browser cannot show. */
async function imageOf(
  key: string,
  drawing: Drawing,
): Promise<DrawnDiagram | null> {
  const { svg, width, height } = drawing
  const url = URL.createObjectURL(diagramFile(svg))
  const image = new Image()
  const loaded = await new Promise<boolean>((resolve) => {
    image.addEventListener("load", () => resolve(true))
    image.addEventListener("error", () => resolve(false))
    image.src = url
  })
  if (!loaded) {
    URL.revokeObjectURL(url)
    return null
  }
  return {
    key,
    url,
    name: diagramName(svg),
    width,
    height,
    length: svg.length,
    image,
    holders: 0,
    dropped: false,
  }
}

function keep(code: string, drawn: DrawnDiagram) {
  const { key } = drawn
  drawings.set(key, drawn)
  sizes.set(code, { width: drawn.width, height: drawn.height })
  keptLength += drawn.length
  for (const [oldest, one] of drawings) {
    const fits = keptLength <= MAX_KEPT && drawings.size <= MAX_IMAGES
    if (fits || oldest === key) break
    drawings.delete(oldest)
    keptLength -= one.length
    one.dropped = true
    release(one)
  }
}

const isSide = (value: unknown): value is number =>
  typeof value === "number" && value >= 1 && value <= MAX_SIDE

/**
 * The result in an answer of the worker, or null for a message that is not
 * the answer to `id`. The worker holds the text of an agent, so its answer is
 * not trusted: a size that is no number or out of bounds draws nothing.
 */
export function readAnswer(
  data: unknown,
  id: number,
): { drawing: Drawing } | { fault: DiagramFault } | null {
  if (typeof data !== "object" || data === null) return null
  const answer = data as Partial<Record<string, unknown>>
  if (answer.id !== id) return null
  if (answer.type === "failed") {
    return { fault: answer.fault === "large" ? "large" : "invalid" }
  }
  if (answer.type !== "drawn" || typeof answer.svg !== "string") return null
  const { svg, width, height } = answer
  return isSide(width) && isSide(height) && svg.length <= MAX_SVG
    ? { drawing: { svg, width, height } }
    : { fault: "large" }
}

const queue: Job[] = []
let current: Job | null = null
let worker: Worker | null = null
let ready = false
let showing = false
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
  job?.done(result)
  next()
}

/** Ends the current job with a fault that its code gives each time. */
function refuse(fault: DiagramFault) {
  if (current !== null) faults.set(current.request.code, fault)
  finish({ fault })
}

/** Makes the image of the current job. No other message counts until then. */
async function show(drawing: Drawing) {
  const job = current
  if (job === null) return
  clearTimeout(timer)
  showing = true
  const drawn = await imageOf(job.key, drawing)
  showing = false
  if (drawn !== null) keep(job.request.code, drawn)
  if (drawn === null) refuse("invalid")
  else finish({ drawn })
}

function start(): Worker {
  const started = new Worker(new URL("./diagram-worker.ts", import.meta.url), {
    type: "module",
    name: "diagram",
  })
  started.addEventListener("message", (event: MessageEvent<DiagramAnswer>) => {
    if (started !== worker || showing) return
    if (!ready) {
      if (event.data?.type !== "ready") return
      ready = true
      send()
      return
    }
    const result =
      current === null ? null : readAnswer(event.data, current.request.id)
    if (result === null) return
    if ("fault" in result) refuse(result.fault)
    else void show(result.drawing)
  })
  started.addEventListener("error", (event) => {
    if (started !== worker) return
    event.preventDefault()
    const loaded = ready
    endWorker()
    // The drawing is there. The next one gets a new worker.
    if (showing) return
    if (loaded) refuse("invalid")
    else finish({ fault: "offline" })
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
