// The thread token stays out of each log line, event, stored row and error
// text (tools for threads spec, rule 3). Each driver puts the token in the
// MCP config of its agent, and an agent can echo its config, so each value
// that a driver gives the runner goes through one of these first.

import { type Scan, tokenScan } from "./token-scan"

import type { DeltaEvent } from "@jrnxf/tiller/chat/protocol"

import type { DriverSink, ToolServerAccess } from "../queue/types"

const mark = "[redacted]"

/**
 * Removes the token of the thread from a text, and each other live token
 * that the registry knows. With no access, the text stays.
 */
export function tokenRedactor(
  access: ToolServerAccess | undefined,
): (text: string) => string {
  if (access === undefined || access.token === "") return (text) => text
  const { token, redact } = access
  return (text) => {
    const own = text.replaceAll(token, mark)
    return redact?.(own) ?? own
  }
}

// A character of a token (base64url, and the fixed `~`).
const tokenChar = /[A-Za-z0-9_~-]/

// The trailing run of token characters of a text, up to `max` of them.
function tailOf(text: string, max: number): string {
  let start = text.length
  while (start > text.length - max && tokenChar.test(text.charAt(start - 1))) {
    start -= 1
  }
  return text.slice(start)
}

// The own token is marked by its windows: each run of `minPiece` (6)
// characters of a text that is also a run of the token, where it stands
// (`token-scan.ts`). The invariant: no text that the sink sends holds 6
// characters in a row that stand in a row in the token of its thread. "A
// text" is each string and key of a stored value, and the joined live text
// of one stream of one turn. So a client sees at most 5 raw characters of
// the token in a row. One of each 5 in a row is the fixed `~`, so that is
// 4 random characters: 24 of the 204 random bits of a token.

/** The live text of one step that went out, and the tail that waits. */
type Stream = {
  delta: DeltaEvent
  /**
   * The trailing run of token characters of the text, up to one less than
   * a token: a token of another thread can still end in the next delta.
   */
  held: string
  /** The characters that came from the driver. */
  taken: number
  /** The characters that went out, after the redact. */
  sent: number
  /** The window scan of the text, after the tokens of other threads. */
  scan: Scan
}

function streamKey(delta: DeltaEvent): string {
  switch (delta.type) {
    case "text.delta":
    case "thinking.delta":
      return `${delta.type} ${delta.step}`
    case "tool.output":
    case "command.delta":
      return `${delta.type} ${delta.toolUseId}`
  }
}

// The value with `fix` run on each string and each key of it. A replace
// in the JSON text can match across an escape: a token that starts with
// n, after a line break, puts `\n` and the rest of the token there, and
// the replace would break the JSON.
function eachString<T>(json: string, fix: (text: string) => string): T {
  return JSON.parse(json, (_key, item: unknown) => {
    if (typeof item === "string") return fix(item)
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      return item
    }
    return Object.fromEntries(
      Object.entries(item).map(([key, inner]) => [fix(key), inner]),
    )
  }) as T
}

/**
 * A sink that removes the tokens from each value before the runner gets
 * it. The redact runs on each string of a value, so the JSON stays valid.
 * With no access, it is the sink itself.
 *
 * The own token goes by one rule, in a live text as in a stored one: each
 * run of 6 or more characters of the token is marked where it stands, with
 * no look at the text around it. A token that a line break, an escape, a
 * colour code or a cut splits is marked in each part of 6 or more, and the
 * text around it stays. The rule needs only the 5 characters on each side
 * of a character, so a live text that comes in deltas waits for 5
 * characters at most, and a delta break changes nothing that a client
 * sees. A stored value (an event, an approval, a question, the result of a
 * turn, a task list and the text of a command) has the rule run on each
 * string and key.
 *
 * A live secret value of the thread (secret prompt spec 5.7) goes by the
 * rule of a token of another thread: `access.redact` marks it whole, and the
 * longest end of a live text that is the start of a live value
 * (`access.hold`) waits for the next delta.
 *
 * A token of another thread stays as on main: the registry keeps only the
 * hash of each token (`access.redact`), so the sink can find only a whole
 * one. The sink holds back the trailing run of token characters of each
 * live text (up to one less than a token) for it, and puts it in front of
 * the next delta of the same text. A stored event of the step, an
 * approval, a question, a command gap and the end of the turn send what
 * waits first, so no text is lost.
 *
 * The limits: a token split into parts of 5 or fewer characters shows, as
 * another form of it does (base64, hex). The `~` carries no information,
 * so a token with each `~` dropped shows in runs of 4. Each run of 6 of a
 * token holds a `~`, so a field name, an id or a word with no `~` never
 * matches. Against 1,000,000 minted tokens, git SHAs, UUIDs, tool use ids,
 * numbers and the repository text matched no window. Text that is 8% `~`
 * (git refs, home paths) matched once in 1.45 billion checks, and then it
 * is marked too. The saved state of a driver and the name of a command
 * keep the whole-token rule, so a resume or a command never gets a wrong
 * mark.
 */
export function redactedSink(
  sink: DriverSink,
  access: ToolServerAccess | undefined,
): DriverSink {
  if (access === undefined || access.token === "") return sink
  const redact = tokenRedactor(access)
  const { token } = access
  const hold = token.length - 1
  const secretHold = access.hold ?? (() => 0)
  // While the thread holds a live secret value, no check of the JSON text
  // decides that a value is clean: JSON escapes a `"`, a `\\` or a tab, so
  // the text holds another form of the value (secret prompt spec 5.7).
  const holdsSecret = access.live ?? (() => false)
  const scan = tokenScan(token, mark)
  // The tokens of other threads.
  const others = (text: string) => access.redact?.(text) ?? text
  // The live texts of each turn, by stream key.
  const turns = new Map<string, Map<string, Stream>>()

  // A whole token in a string is in its JSON as it is, as JSON escapes no
  // token character. So a JSON with no match holds no token.
  function clean<T>(value: T): T {
    const json = JSON.stringify(value)
    if (json === undefined) return value
    if (!holdsSecret() && redact(json) === json) return value
    return eachString(json, redact)
  }

  // A stored value with the tokens of other threads removed, and each
  // window of the own token marked, on each string and key. JSON escapes no
  // token character, so a window in a string is in the JSON as it is, and a
  // JSON with no window and no other token holds none.
  function cleanStored<T>(value: T): T {
    const json = JSON.stringify(value)
    if (json === undefined) return value
    const other = holdsSecret() || others(json) !== json
    if (!other && !scan.holds(json)) return value
    return eachString(
      json,
      other ? (text) => scan.whole(others(text)) : scan.whole,
    )
  }

  // Sends what waits in a stream: the held tail goes through the scan, and
  // the scan lets go of what waits in it, raw. The scan keeps the
  // characters that it saw, so the next character still completes a
  // window, and the rest of a piece is marked.
  function release(turn: string, stream: Stream) {
    const text = scan.feed(stream.scan, stream.held) + scan.flush(stream.scan)
    stream.held = ""
    if (text !== "") out(turn, stream, text)
  }

  // Sends a text of the stream.
  function out(turn: string, stream: Stream, text: string) {
    const { delta } = stream
    const at = delta.type === "command.delta" ? { at: stream.sent } : {}
    stream.sent += text.length
    sink.live(turn, clean({ ...delta, ...at, text }))
  }

  function live(turn: string, delta: DeltaEvent) {
    let streams = turns.get(turn)
    if (streams === undefined) {
      streams = new Map()
      turns.set(turn, streams)
    }
    const key = streamKey(delta)
    const cut = delta.type === "tool.output" && delta.cut === true
    let stream = streams.get(key)
    if (stream === undefined) {
      stream = { delta, held: "", taken: 0, sent: 0, scan: scan.start() }
      streams.set(key, stream)
    } else if (cut) {
      // The text of a cut starts where the output was cut, and replaces it.
      // What waits goes away. The scan keeps the characters before it that
      // a client got, so the text of the cut still completes their window.
      stream.held = ""
      stream.taken = 0
      stream.sent = 0
      scan.drop(stream.scan)
    }
    // A command delta that does not follow the last one keeps its offset,
    // and what waits before it goes out first. The scan reads the text on
    // both sides of the gap as one text.
    if (delta.type === "command.delta" && delta.at !== stream.taken) {
      release(turn, stream)
      stream.sent += delta.at - stream.taken
      stream.taken = delta.at
    }
    stream.taken += delta.text.length
    stream.delta = delta
    const text = others(stream.held + delta.text)
    // The end that can still grow into a token of another thread, or into
    // a live secret value of this thread (secret prompt spec 5.7), waits.
    const kept = Math.max(tailOf(text, hold).length, secretHold(text))
    const tail = text.slice(text.length - kept)
    stream.held = tail
    const now = scan.feed(stream.scan, text.slice(0, text.length - tail.length))
    // A delta with no text to send yet sends nothing, unless it cuts.
    if (now !== "" || cut) out(turn, stream, now)
    // No driver sends a cut today, but the protocol allows it.
    // Only the first part of a cut replaces the output. The held tail of it
    // goes out later, and it must add to that part, not replace it.
    if (delta.type === "tool.output" && cut) {
      const { cut: _cut, ...rest } = delta
      stream.delta = rest
    }
  }

  // Sends what waits, of one step or of the whole turn. A stream stays
  // until the turn ends, so a later delta of it keeps its offset and its
  // scan.
  function flush(turn: string, step?: number) {
    for (const stream of turns.get(turn)?.values() ?? []) {
      if (step !== undefined && stream.delta.step !== step) continue
      release(turn, stream)
    }
  }

  return {
    event(turn, event) {
      if ("step" in event && typeof event.step === "number") {
        flush(turn, event.step)
      }
      sink.event(turn, cleanStored(event))
    },
    live,
    ended(turn, outcome) {
      flush(turn)
      turns.delete(turn)
      sink.ended(turn, cleanStored(outcome))
    },
    approval(turn, request) {
      flush(turn)
      return sink.approval(turn, cleanStored(request))
    },
    question(turn, request) {
      flush(turn)
      return sink.question(turn, cleanStored(request))
    },
    saved: (data) => sink.saved(clean(data)),
    begin: (turn, model) => sink.begin(turn, model),
    tasks: (list) => sink.tasks(cleanStored(list)),
    tasksEnded: (ended) => sink.tasksEnded(cleanStored(ended)),
    pending: (list) => sink.pending(list),
    taskStopped: (stopped) => sink.taskStopped(cleanStored(stopped)),
    process: (turn, pid) => sink.process(turn, pid),
    exited: (turn, pid, end) => sink.exited(turn, pid, end),
    mode: (turn, mode) => sink.mode(turn, mode),
    modeChanged: (mode) => sink.modeChanged(mode),
    commands: (list) =>
      sink.commands(
        list.map((command) => ({
          ...cleanStored(command),
          name: clean(command.name),
        })),
      ),
  }
}
