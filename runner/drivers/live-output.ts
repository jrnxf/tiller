// The output of a command, made fit for a page and for the store. An agent
// sends what the command prints: 100 MB in a second, colors, a progress bar,
// or a key of the environment. Each driver gives its raw output to this one
// place, so one set of limits and one redact hold for each agent. The agent
// has the real output already: only the copy of tiller changes.

import {
  plainText,
  unfinishedAt,
  type ToolOutputEvent,
} from "@jrnxf/tiller/chat/protocol"

import {
  hideSecrets,
  PIECE_CHARS,
  pieceAt,
  scrubValues,
  secretForms,
  secretSpans,
  secretsOf,
} from "./scrub"

import type { StoredEventBody } from "@jrnxf/tiller/chat/protocol"

import type { DriverSink } from "../queue/types"

type Timers = {
  set(run: () => void, ms: number): unknown
  clear(handle: unknown): void
}

export const realTimers: Timers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

/**
 * The most characters that a call keeps, and that a page shows. A text over
 * it loses its start down to `KEEP_CHARS`, so a long output is cut once in a
 * while and not with each line.
 */
export const LIVE_MAX_CHARS = 24_000
const KEEP_CHARS = 12_000

// The most raw characters that wait for the next update.
const RAW_CHARS = 64_000

// The shortest time between two updates of one call, and the characters that
// go out for each ms of it. A large update makes the next one wait longer,
// so one call sends about 32,000 characters each second at most.
const UPDATE_MS = 250
const CHARS_PER_MS = 32

// A line longer than this counts as one with no end.
const LINE_CHARS = 4096

// What a line with no end loses at a cut: half of a word can be half of a
// password.
const BLIND_CHARS = 1024

// Stands in front of a text whose start is gone. It leaves with its line when
// the command writes that line again, as a progress bar does.
const LOST = "\uFFFF"

type Call = {
  delta: ToolOutputEvent
  secrets: readonly string[]
  /** What came after the last update, as the command wrote it. */
  raw: string
  /** The plain text so far, with its secrets. It never leaves this file. */
  text: string
  /**
   * True when `text` has no safe start: characters in front of it are gone,
   * so it can start inside a secret. Nothing of it shows until it has one.
   */
  gap: boolean
  /** True while a line with no end gives no safe start, so none of it shows. */
  blind: boolean
  /** True when the start of the output is not in `text`. */
  cut: boolean
  /** What the page has. */
  shown: string
  shownCut: boolean
  shownLast: boolean
  /** The pause after an update. */
  pause: unknown
  /** True when output came in the pause. */
  waits: boolean
}

/**
 * A sink that shapes each `tool.output`: at most one update each 250ms for a
 * call, the last 24,000 characters at most, plain text, and no secret of the
 * environment. The final output of each call and the errors of a turn lose the
 * secrets too, before the runner stores them. The other calls go through as
 * they are.
 *
 * The live text holds back its end while that can still become a secret. A cut
 * takes the raw text, with the redact after it, and a cut text starts at a new
 * line, so no part of a secret shows.
 */
export function liveOutputSink(
  sink: DriverSink,
  timers: Timers,
  own: Readonly<Record<string, string>> = {},
): DriverSink {
  const turns = new Map<string, Map<string, Call>>()
  const secretsNow = () => secretForms(secretsOf(process.env, own))

  function take(turn: string, delta: ToolOutputEvent) {
    let calls = turns.get(turn)
    if (calls === undefined) {
      calls = new Map()
      turns.set(turn, calls)
    }
    let call = calls.get(delta.toolUseId)
    if (call === undefined) {
      call = {
        delta,
        secrets: secretsNow(),
        raw: "",
        gap: false,
        blind: false,
        text: "",
        cut: false,
        shown: "",
        shownCut: false,
        shownLast: false,
        pause: null,
        waits: false,
      }
      calls.set(delta.toolUseId, call)
    }
    call.delta = delta
    if (delta.cut === true || delta.replace === true) {
      call.raw = ""
      call.text = delta.cut === true ? LOST : ""
      call.cut = false
      call.gap = delta.cut === true
      // The agent has no more of this text, so to wait for more is no use.
      call.blind = call.gap
    }
    call.raw += delta.text
    if (call.raw.length > 2 * RAW_CHARS) {
      call.raw = call.raw.slice(-RAW_CHARS)
      call.text = LOST
      call.gap = true
    }
    if (call.pause === null) update(turn, call)
    else call.waits = true
  }

  function send(turn: string, call: Call, delta: ToolOutputEvent) {
    call.shownLast = delta.last === true
    call.pause = timers.set(
      () => {
        call.pause = null
        if (call.waits) update(turn, call)
      },
      Math.max(UPDATE_MS, delta.text.length / CHARS_PER_MS),
    )
    sink.live(turn, delta)
  }

  function update(turn: string, call: Call) {
    call.waits = false
    read(call)
    const { cut: _cut, replace: _replace, ...delta } = call.delta
    if (call.gap) {
      // The page keeps its old text until a safe one comes. It says so for a
      // line with no end, which can take as long as its command.
      if (call.blind && call.shown !== "" && !call.shownLast) {
        send(turn, call, { ...delta, text: "", last: true })
      }
      return
    }
    const text = scrubValues(
      call.text.slice(0, heldAt(call.text, call.secrets)),
      call.secrets,
    )
    // A cut can leave no text that is safe to show. The old text stays.
    if (text === "") return
    const before = call.shown
    const adds = call.cut === call.shownCut && text.startsWith(before)
    const last = call.delta.last === true
    if (adds && text === before && last === call.shownLast) return
    call.shown = text
    call.shownCut = call.cut
    send(turn, call, {
      ...delta,
      text: adds ? text.slice(before.length) : text,
      ...(adds ? {} : call.cut ? { cut: true } : { replace: true }),
    })
  }

  /** Ends a call. `rest` sends what waits, for a call with no result. */
  function close(turn: string, call: Call, rest: boolean) {
    if (call.pause !== null) timers.clear(call.pause)
    turns.get(turn)?.delete(call.delta.toolUseId)
    if (!rest || !call.waits) return
    update(turn, call)
    if (call.pause !== null) timers.clear(call.pause)
  }

  const hidden = (event: StoredEventBody): StoredEventBody =>
    event.type === "tool.result"
      ? { ...event, output: hideSecrets(event.output, secretsNow()) }
      : event

  return {
    ...sink,
    live(turn, delta) {
      if (delta.type === "tool.output") take(turn, delta)
      else sink.live(turn, delta)
    },
    event(turn, event) {
      // The result holds the whole output, so nothing live comes after it.
      if (event.type === "tool.result" || event.type === "step.end") {
        for (const call of turns.get(turn)?.values() ?? []) {
          if (call.delta.step !== event.step) continue
          close(turn, call, event.type === "step.end")
        }
      }
      sink.event(turn, hidden(event))
    },
    ended(turn, outcome) {
      for (const call of turns.get(turn)?.values() ?? []) {
        close(turn, call, true)
      }
      turns.delete(turn)
      const { result, lines } = outcome
      const secrets = secretsNow()
      const errors = result.errors.map((one) => hideSecrets(one, secrets))
      sink.ended(turn, {
        ...outcome,
        result: { ...result, errors },
        ...(lines === undefined ? {} : { lines: lines.map(hidden) }),
      })
    },
  }
}

/** Puts the raw text into the plain text, and cuts a text that is too long. */
function read(call: Call) {
  const end = unfinishedAt(call.raw)
  const raw = call.raw.slice(0, end)
  call.raw = call.raw.slice(end)
  // The last line can go on, or start again.
  const line = call.text.lastIndexOf("\n") + 1
  call.text = call.text.slice(0, line) + plainText(call.text.slice(line) + raw)
  if (call.gap) startAt(call, safeStart(call, 0))
  if (call.text.length > LIVE_MAX_CHARS) {
    startAt(call, safeStart(call, call.text.length - KEEP_CHARS))
  }
}

/** Drops the text in front of `start`, or all of it when no start is safe. */
function startAt(call: Call, start: number | null) {
  // A text after a gap waits for more, up to the limit.
  if (start === null && call.gap && call.text.length <= LIVE_MAX_CHARS) return
  call.gap = start === null
  call.blind = call.gap
  call.text = start === null ? LOST : call.text.slice(start)
  call.cut = true
}

/**
 * The first place at or after `from` where a text can start with no part of
 * a secret in front, or null: the start of a line. A line with no end has no
 * such place, so it loses more than the longest secret, and then all to the
 * end of a word.
 */
function safeStart(call: Call, from: number): number | null {
  const { text, secrets } = call
  // A secret of more lines can start before the text.
  const lines = secrets.find((secret) => secret.includes("\n"))?.length ?? 0
  // The command wrote the first line again, so its start is whole.
  if (call.gap && lines === 0 && !text.startsWith(LOST)) return 0
  const line = text.indexOf("\n", from + lines)
  let start: number | null =
    line >= 0 && line - from - lines < LINE_CHARS
      ? line + 1
      : wordEnd(call, from + Math.max(BLIND_CHARS, secrets[0]?.length ?? 0))
  // A secret can go over the start: then the text starts after it.
  for (const span of secretSpans(text, secrets)) {
    if (start === null || span.start >= start) break
    if (start < span.end) start = wordEnd(call, span.end)
  }
  // Nor inside a secret whose rest did not come yet.
  return start !== null && start > pieceAt(text, secrets, 1) ? null : start
}

/**
 * The first place at or after `from` that is not inside the user part of a
 * URL, where a password can stand: after a space, an `@` or a `/` (but not
 * the slashes of `://`). A text with none of them, as a base64, can start at
 * `from` when no URL is open there.
 */
function wordEnd({ text, gap }: Call, from: number): number | null {
  if (from > text.length) return null
  const ends = /[\s@]|(?<![:/])\//g
  ends.lastIndex = from
  if (ends.test(text)) return ends.lastIndex
  const url = text.lastIndexOf("://")
  if (gap || (url >= 0 && !/[\s@]/.test(text.slice(url)))) return null
  // Not in the middle of an emoji.
  return /^[\uDC00-\uDFFF]/.test(text.slice(from, from + 1)) ? from + 1 : from
}

/** Where the end of the text starts that can still become a secret. */
function heldAt(text: string, secrets: readonly string[]): number {
  const held = pieceAt(text, secrets, PIECE_CHARS)
  // The user part of a URL ends at its `@`: `https://user:password@host`.
  const url = text.lastIndexOf("://") + 3
  const at =
    url > 2 && !/[\s/@]/.test(text.slice(url)) ? Math.min(held, url) : held
  // A place inside a complete secret would cut it, and its start then matches
  // no secret: the end of `ab-cd-ab` is also the start of the next one.
  const inside = secretSpans(text, secrets).find(
    ({ start, end }) => start < at && at < end,
  )
  return inside?.start ?? at
}
