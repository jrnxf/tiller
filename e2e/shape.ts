// The shape check of a skeleton (docs/skeleton-shape.md). It builds a
// production web app that keeps the fake thread source, so the page reads its
// data from itself, and serves it with a plain file server.
// The check holds the data of the page a few seconds, so the skeleton shows,
// then lets it load.
// It opens the page twice: a first visit with an empty browser store, and a
// repeat visit that reads what the first one saved.
//
// The page is the new thread page of a thread source, on a phone. The check
// holds the fake thread source. With --trusted, the browser trusts every
// folder, so the page shows no trust row. With --long, the fake repositories
// get long names.
//
// It writes:
//
//   shape.json             each frame where a part moved, with the top and
//                          the height of each part
//   <visit>-skeleton.png   the skeleton, before the data loads
//   <visit>-loaded.png     the page, after it loads
//   report.md              the top and the height of each part before and after load
//
//   bun run shape [--width 195] [--height 700] [--hold 3000] [--out <dir>]
//                 [--trusted] [--long] [--no-build]
//
// It exits 1 when a part has another top or height after load, or when a
// part moves between any two frames from the first frame with the screen
// (sampled after each paint), so an agent can loop on it. It prints the page
// time and the part of each such move. Each part in each frame pair counts
// once, so one move of 150ms counts several times. The check snaps each top
// and height to device pixels, so a change that stays inside one device
// pixel is not a move, and a slow move counts each time it crosses one. A
// part that takes its shape from the store (`saved`) may move from the
// skeleton to the page on a first visit: a first visit cannot know it. Such
// a move counts only on the repeat visit, and the report lists it on the
// first visit too. A move between two loaded frames counts on every visit.
// A frame with no screen after the first sample has no parts, so a blank
// flash counts as a move on every visit, also in the skeleton, and a screen
// that goes and does not come back for 2s exits 1, also in the skeleton. It
// exits 2 when it cannot measure: a width of 768px or more on the new thread
// page, a failed build, a timeout, a missing part or an error in the page. A
// page error stops the check at once and prints its stack.

import { type Browser, chromium, type Page } from "@playwright/test"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { build } from "vite"

const root = join(import.meta.dir, "..")
// Out of web/dist: the package check fails on a build with the fake source.
const checkDist = join(root, "build/web-shape")
// From 768px (48rem, PHONE_QUERY) up, the new thread page draws the desktop
// layout, which has other parts.
const PHONE_MAX = 767

// The pages render at two device pixels to a CSS pixel. The sampler snaps
// each top and height to device pixels, and the check compares the snapped
// values exactly. In 165 earlier runs every top and height was a whole CSS
// pixel, so the snap adds no noise.
const DEVICE_SCALE = 2

// A screen that goes in the skeleton for this long ends the wait for load,
// so the check counts the parts that went and does not time out.
const GONE_MS = 2000

type Box = { top: number; height: number }
/** A sampled frame, with each top and height in CSS pixels snapped to device
 *  pixels. `blank` marks a frame with no screen after the first sample: it
 *  has no parts, and it keeps the `busy` of the frame before. */
type Frame = { t: number; busy: boolean; blank?: true } & Partial<
  Record<string, Box>
>

/** A part of the frame that the skeleton and the page share. */
type Part = {
  /** An expression of the screen `s` and `busy`, true while the skeleton
   *  shows. */
  path: string
  /** True when the part shows only on some pages. It must be in both
   *  frames or in neither. Any other part must be in both. */
  optional?: true
  /** True when the skeleton takes the shape of the part from the browser
   *  store. A move of it counts only on the repeat visit. */
  saved?: true
}

/**
 * A page that the check measures: its screen, and the parts of the frame
 * that the skeleton and the page share.
 */
type Screen = {
  screen: string
  parts: Record<string, Part>
}

const NEW_THREAD: Screen = {
  screen: "new-thread",
  // The header, the row of the machines, the repository label, the chips and
  // the trust row of the column, and the composer. The chips, the trust row and the height of
  // the composer come from the store. The trust row shows for a folder that
  // the browser does not trust.
  parts: {
    header: { path: `s.children[0]` },
    machines: { path: `s.children[1]?.children[0]`, saved: true },
    label: { path: `s.children[1]?.children[1]` },
    chips: { path: `s.children[1]?.children[2]`, saved: true },
    trust: {
      path: `s.children[1]?.children[3]`,
      optional: true,
      saved: true,
    },
    composer: { path: `s.children[2]?.firstElementChild`, saved: true },
  },
}

// Marks each folder on the fake runner of the page: the root holds every
// folder. The fake source loads late, so this waits for it.
const TRUST_ALL = `(() => {
  const mark = () => globalThis.fakeThreadSource
    ? globalThis.fakeThreadSource.trustAll()
    : setTimeout(mark, 10)
  mark()
})()`

// The fake repository whose name --long makes long.
const SHORT_NAME = "example/race-timer"
const LONG_NAME = "example/race-timer-results-and-split-times-board"

/**
 * Samples the parts after each paint and keeps a frame when one moved. A
 * task that a requestAnimationFrame callback posts runs after the paint of
 * that frame, so a shape that a ResizeObserver changes before the paint is
 * never sampled. The task has the user-blocking priority, so Chromium runs
 * it before a render task of React (a MessageChannel message) that was
 * posted before it: the sample never reads a commit that was not painted.
 * No spec sets this order. It was measured on Chromium 159.0.8154.6
 * (Playwright 1.65.1): 0 of 4400 samples read an unpainted change, against 5
 * of 4400 with a MessageChannel sampler. Each top and height is snapped to
 * device pixels, and a frame is kept only when a snapped value changed.
 * After the first sample, a frame with no screen is a blank frame with no
 * parts.
 */
function watchParts({ screen, parts }: Screen): string {
  return `(() => {
  const frames = (window.shapeFrames = [])
  let last = ""
  const snap = (v) => Math.round(v * devicePixelRatio) / devicePixelRatio
  const sample = () => {
    const s = document.querySelector('[data-screen="${screen}"]')
    const t = Math.round(performance.now())
    if (!s && frames.length > 0) {
      const frame = { t, busy: frames[frames.length - 1].busy, blank: true }
      const key = JSON.stringify({ ...frame, t: 0 })
      if (key !== last) { last = key; frames.push(frame) }
    }
    if (s) {
      const busy = s.hasAttribute("aria-busy")
      const frame = { t, busy }
      ${Object.entries(parts)
        .map(
          ([name, { path }]) => `{
        const el = ${path}
        if (el) {
          const b = el.getBoundingClientRect()
          frame.${name} = { top: snap(b.top), height: snap(b.height) }
        }
      }`,
        )
        .join("\n")}
      const key = JSON.stringify({ ...frame, t: 0 })
      if (key !== last) { last = key; frames.push(frame) }
    }
    requestAnimationFrame(next)
  }
  const next = () => scheduler.postTask(sample, { priority: "user-blocking" })
  requestAnimationFrame(next)
})()`
}

function log(line: string): void {
  console.log(`[shape ${new Date().toISOString().slice(11, 19)}] ${line}`)
}

/** The required parts that are not in the skeleton frame or the loaded
 *  frame. */
function missing(screen: Screen, skeleton?: Frame, loaded?: Frame): string[] {
  if (skeleton === undefined || loaded === undefined) {
    return [
      ...(skeleton === undefined ? ["no skeleton frame"] : []),
      ...(loaded === undefined ? ["no loaded frame"] : []),
    ]
  }
  return Object.entries(screen.parts).flatMap(([name, part]) =>
    part.optional
      ? []
      : [
          ...(skeleton[name] === undefined
            ? [`${name}: not in the skeleton`]
            : []),
          ...(loaded[name] === undefined
            ? [`${name}: not on the loaded page`]
            : []),
        ],
  )
}

/** A part of a loaded frame whose top or height differ in the skeleton.
 *  An optional part on only one of them moved too. */
type Move = { part: string; text: string }

function moved(
  screen: Screen,
  skeleton: Frame,
  loaded: Frame,
  /** True when a required part on one side only is a move too: between
   *  two frames of a page, a part that shows or goes moves the page. The
   *  text then says "before" and "after". */
  everyPart = false,
): Move[] {
  const [from, to] = everyPart
    ? ["before", "after"]
    : ["in the skeleton", "on the page"]
  return Object.keys(screen.parts).flatMap((part) => {
    const a = skeleton[part]
    const b = loaded[part]
    if (a === undefined && b === undefined) return []
    // A required part on one side only is a missing part (missing()).
    if (a === undefined || b === undefined) {
      if (!everyPart && !screen.parts[part]?.optional) return []
      return [
        {
          part,
          text:
            a === undefined
              ? `${part}: not ${from}, ${b?.height}px ${to}`
              : `${part}: ${a.height}px ${from}, not ${to}`,
        },
      ]
    }
    // Both values are snapped to device pixels (watchParts).
    return a.top === b.top && a.height === b.height
      ? []
      : [
          {
            part,
            text: `${part}: top ${a.top}px to ${b.top}px, height ${a.height}px to ${b.height}px`,
          },
        ]
  })
}

/** A move between two painted frames of a visit, at the page time of the
 *  later frame. `fromSkeleton` is true when the earlier frame is a
 *  skeleton frame and neither frame is blank: the skeleton frames and the
 *  swap to the page. The store cannot explain a blank frame, so a pair
 *  with one is never exempt. */
type FrameMove = Move & { t: number; fromSkeleton: boolean }

/**
 * Each move between two painted frames from the first frame with the
 * screen: the skeleton frames, the swap to the page and the frames after
 * load. A move of 150ms that ends in the shape of the skeleton leaves the
 * first and the last frame the same, so only this finds it.
 */
function frameMoves(screen: Screen, frames: readonly Frame[]): FrameMove[] {
  return frames.slice(1).flatMap((frame, index) => {
    const before = frames[index]
    if (before === undefined) return []
    return moved(screen, before, frame, true).map((move) => ({
      ...move,
      t: frame.t,
      fromSkeleton: before.busy && !before.blank && !frame.blank,
    }))
  })
}

/** The errors of the page, which stop the check at once: the page may have
 *  drawn an error screen, or nothing, and may never leave its skeleton. */
class PageErrors extends Error {
  constructor(errors: readonly string[]) {
    super(
      `${errors.length} errors in the page, so the shape is not measured:\n${errors.join("\n")}`,
    )
  }
}

/** Follows the errors of a page. `until` ends a wait at the first one. */
function watchErrors(page: Page): {
  errors: string[]
  until<T>(wait: Promise<T>): Promise<T>
} {
  const errors: string[] = []
  const failed = Promise.withResolvers<never>()
  // A page with no error never settles this, and a wait with no listener
  // must not make it an unhandled rejection.
  failed.promise.catch(() => {})
  page.on("pageerror", (error) => {
    errors.push(error.stack ?? error.message)
    failed.reject(new PageErrors(errors))
  })
  return {
    errors,
    until: (wait) => {
      if (errors.length > 0) return Promise.reject(new PageErrors(errors))
      return Promise.race([wait, failed.promise])
    },
  }
}

/**
 * Builds the web app as a user gets it, so React runs each effect once. A dev
 * build runs each effect twice (StrictMode). `DEV` is true for this build
 * only, because the app loads the fake thread source only then.
 */
async function buildWeb(): Promise<void> {
  // Vite keeps a NODE_ENV of the shell, and "development" gives the dev React.
  process.env.NODE_ENV = "production"
  await build({
    configFile: join(root, "web/vite.config.ts"),
    mode: "production",
    logLevel: "error",
    define: { "import.meta.env.DEV": "true" },
    build: { outDir: checkDist, emptyOutDir: true },
  })
}

/**
 * Serves the web build of the check. The fake thread source is in the page,
 * so each data path answers 404.
 */
function serveBuild() {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url)
      if (/^\/(api|v1)\//.test(pathname)) {
        return new Response(null, { status: 404 })
      }
      const file = Bun.file(join(checkDist, pathname))
      if (await file.exists()) return new Response(file)
      // A page of the app. A missing file is no page.
      return pathname.includes(".")
        ? new Response(null, { status: 404 })
        : new Response(Bun.file(join(checkDist, "index.html")))
    },
  })
}

type Visit = {
  name: string
  /** True on a repeat visit: a move of a saved part counts too. */
  repeat: boolean
  frames: Frame[]
  /** The skeleton frame that the check compares with the loaded one. */
  skeleton?: Frame
  loaded?: Frame
  /** The page time of the first blank frame of a screen that went and did
   *  not come back. */
  wentAt?: number
}

async function visit(
  page: Page,
  name: string,
  repeat: boolean,
  out: string,
  until: <T>(wait: Promise<T>) => Promise<T>,
): Promise<Visit> {
  // The frames tell the skeleton: a short one can go before a locator
  // sees it.
  await until(
    page.waitForFunction(() =>
      (window as unknown as { shapeFrames: Frame[] }).shapeFrames.some(
        (frame) => frame.busy,
      ),
    ),
  )
  await page.screenshot({ path: join(out, `${name}-skeleton.png`) })
  // The wait ends at load, or when the screen is gone for GONE_MS: a
  // screen that goes in the skeleton keeps the busy of the frame before.
  await until(
    page.waitForFunction((goneMs) => {
      const last = (
        window as unknown as { shapeFrames: Frame[] }
      ).shapeFrames.at(-1)
      return (
        last?.busy === false ||
        (last?.blank === true && performance.now() - last.t > goneMs)
      )
    }, GONE_MS),
  )
  // The page settles: its fonts and its last layout.
  await until(page.waitForTimeout(1500))
  await page.screenshot({ path: join(out, `${name}-loaded.png`) })
  const frames = await page.evaluate(
    () => (window as unknown as { shapeFrames: Frame[] }).shapeFrames,
  )
  const skeleton = frames.findLast((frame) => frame.busy && !frame.blank)
  // A screen that goes and does not come back leaves a blank last frame.
  // The loaded frame is the last one with the screen, so the frame moves
  // count the parts that went, and the check exits 1, not 2.
  const loaded = frames.findLast((frame) => !frame.blank)
  const wentAt = frames.at(-1)?.blank ? frames.at(-1)?.t : undefined
  return { name, repeat, frames, skeleton, loaded, wentAt }
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      width: { type: "string", default: "195" },
      height: { type: "string", default: "700" },
      hold: { type: "string", default: "3000" },
      out: { type: "string" },
      trusted: { type: "boolean", default: false },
      long: { type: "boolean", default: false },
      "no-build": { type: "boolean", default: false },
    },
  })
  const screen = NEW_THREAD
  const viewport = {
    width: Number(values.width),
    height: Number(values.height),
  }
  if (!(viewport.width > 0 && viewport.width <= PHONE_MAX)) {
    throw new Error(
      `--width ${values.width}: give a phone width of ${PHONE_MAX}px or less`,
    )
  }
  const hold = Number(values.hold)
  const out = resolve(
    values.out ??
      join(
        root,
        "replays",
        `shape-${screen.screen}-${viewport.width}-${new Date().toISOString().replaceAll(/[:.]/g, "-")}`,
      ),
  )
  await mkdir(out, { recursive: true })
  if (!values["no-build"]) {
    log("building the web app of the check")
    await buildWeb()
  }
  const server = serveBuild()
  let browser: Browser | undefined
  try {
    browser = await chromium.launch()
    const context = await browser.newContext({
      viewport,
      deviceScaleFactor: DEVICE_SCALE,
      // The service worker answers the repeat visit from its cache, and the
      // route below then never holds the fake source.
      serviceWorkers: "block",
    })
    await context.addInitScript(watchParts(screen))
    if (values.trusted) await context.addInitScript(TRUST_ALL)
    const page = await context.newPage()
    const { until, errors } = watchErrors(page)
    // The skeleton shows while the fake source loads.
    await page.route("**/fake-source-*.js", async (route) => {
      await Bun.sleep(hold)
      if (!values.long) {
        await route.fallback()
        return
      }
      const response = await route.fetch()
      const body = (await response.text()).replaceAll(SHORT_NAME, LONG_NAME)
      await route.fulfill({ response, body })
    })
    await page.goto(`${server.url.origin}/threads/new`)
    const first = await visit(page, "first", false, out, until)
    await page.reload()
    const repeat = await visit(page, "repeat", true, out, until)
    const visits = [first, repeat]
    await writeFile(join(out, "shape.json"), JSON.stringify(visits, null, 2))
    if (errors.length > 0) throw new PageErrors(errors)

    const lines = [
      `# Shape of ${screen.screen} at ${viewport.width}x${viewport.height}`,
      "",
      "A part marked (saved) takes its shape from the browser store, so its move from the skeleton to the page counts only on the repeat visit. A move between two loaded frames counts on every visit.",
      "",
    ]
    let findings = 0
    let gaps = 0
    for (const { name, repeat, frames, skeleton, loaded, wentAt } of visits) {
      lines.push(
        `## ${name}`,
        "",
        "| Part | Skeleton | Loaded |",
        "| --- | --- | --- |",
      )
      for (const [part, { saved }] of Object.entries(screen.parts)) {
        const cell = (box: Box | undefined) =>
          box === undefined ? "none" : `${box.height}px at ${box.top}px`
        lines.push(
          `| ${part}${saved ? " (saved)" : ""} | ${cell(skeleton?.[part])} | ${cell(loaded?.[part])} |`,
        )
      }
      const lost = missing(screen, skeleton, loaded)
      const moves =
        skeleton === undefined || loaded === undefined
          ? []
          : moved(screen, skeleton, loaded)
      // On a first visit, a part that takes its shape from the store is
      // only reported.
      const counted = moves.filter(
        (move) => repeat || !screen.parts[move.part]?.saved,
      )
      // On a first visit, a saved part may move from the skeleton to the
      // page. A move between two loaded frames counts on every visit.
      const steps = frameMoves(screen, frames)
      const countedSteps = steps.filter(
        (move) =>
          repeat || !move.fromSkeleton || !screen.parts[move.part]?.saved,
      )
      gaps += lost.length
      findings += counted.length + countedSteps.length
      lines.push(
        "",
        ...(wentAt === undefined
          ? []
          : [
              `- screen went at ${wentAt}ms, so Loaded is the last frame with the screen, and ${name}-loaded.png shows the page with no screen`,
            ]),
        ...lost.map((text) => `- ${text}`),
        ...moves.map(
          (move) =>
            `- ${move.text}${counted.includes(move) ? "" : " (reported, not counted)"}`,
        ),
        "",
      )
      if (steps.length > 0) {
        lines.push(
          "Moves between two frames, at the page time of the later frame:",
          "",
          ...steps.map(
            (move) =>
              `- ${move.t}ms: ${move.text}${countedSteps.includes(move) ? "" : " (reported, not counted)"}`,
          ),
          "",
        )
      }
      for (const move of countedSteps) {
        log(`${name}: ${move.t}ms: ${move.text}`)
      }
    }
    await writeFile(join(out, "report.md"), lines.join("\n"))
    if (gaps > 0) throw new Error(`${gaps} missing parts: ${out}`)
    log(`${findings} moves: ${out}`)
    return findings > 0 ? 1 : 0
  } finally {
    await browser?.close()
    await server.stop(true)
  }
}

process.exit(
  await main().catch((error: unknown) => {
    console.error(error)
    return 2
  }),
)
