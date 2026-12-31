// The cut of an event over the size limit of an entry (protocol issue 08,
// spec 5.15). A pure function: the thread host stores the whole string of
// each cut in the file store and fills `file` before it appends the event.
import {
  ENTRY_MAX_BYTES,
  eventBytes,
  type Cut,
  type ResultEvent,
} from "@jrnxf/tiller/chat/protocol"

/** One KiB. */
const KIB = 1024

/** A string under this size is never cut. */
export const CUT_MIN_BYTES = KIB

/** The first cut keeps at most this much of the start of its string. */
const FIRST_HEAD_BYTES = 48 * KIB

/** The first cut keeps at most this much of the end of its string. */
const FIRST_TAIL_BYTES = 8 * KIB

/**
 * The most cuts of one event (spec 5.15). Each cut writes a file of its
 * whole string before the entry, so the cap bounds the file writes of one
 * event. In practice three strings of an event get long.
 */
export const MAX_CUTS = 64

/** A cut keeps the start and the end of its string, 6 parts to 1. */
const HEAD_PARTS = 6
const TAIL_PARTS = 1

/**
 * The room of the id of a file in a cut: the runner fills `file` after the
 * cut, so the cut counts each one as an id of 64 characters.
 */
const FILE_PLACEHOLDER = "0".repeat(64)

/** One cut string, with the whole value that the file store keeps. */
export type CutPart = {
  path: (string | number)[]
  bytes: number
  whole: string
}

export type CutOutcome<T> = {
  /**
   * The event cut until it fits, with `cut`. An event that still does not
   * fit keeps each cut that it got. An event with no cut is the event as
   * it came.
   */
  event: T
  /** The whole string of each cut, in the order of `cut`. */
  parts: CutPart[]
}

const encoder = new TextEncoder()

function utf8Bytes(text: string): number {
  return encoder.encode(text).byteLength
}

/** The bytes that one code point takes in the JSON of a string, in UTF-8. */
function jsonBytesOf(code: number): number {
  if (code === 0x22 || code === 0x5c) return 2
  if (code < 0x20) {
    // \b \t \n \f \r get a short escape, the other control characters \uXXXX.
    return code === 8 || code === 9 || code === 10 || code === 12 || code === 13
      ? 2
      : 6
  }
  if (code < 0x80) return 1
  if (code < 0x800) return 2
  // JSON.stringify writes a lone surrogate as \uXXXX.
  if (code >= 0xd800 && code <= 0xdfff) return 6
  if (code < 0x10000) return 3
  return 4
}

/** The end of the longest start of `text` whose JSON fits `budget` bytes. */
function headEnd(text: string, budget: number): number {
  let used = 0
  let index = 0
  while (index < text.length) {
    const code = text.codePointAt(index) ?? 0
    const cost = jsonBytesOf(code)
    if (used + cost > budget) break
    used += cost
    index += code > 0xffff ? 2 : 1
  }
  return index
}

/**
 * The start of the longest end of `text` whose JSON fits `budget` bytes. It
 * stops at `floor`, the end of the start that the cut keeps.
 */
function tailStart(text: string, budget: number, floor: number): number {
  let used = 0
  let index = text.length
  while (index > floor) {
    // A low surrogate after a high one is the second half of one character.
    const low = text.charCodeAt(index - 1)
    const high = index - 2 >= floor ? text.charCodeAt(index - 2) : 0
    const pair =
      low >= 0xdc00 && low <= 0xdfff && high >= 0xd800 && high <= 0xdbff
    const code = pair ? (text.codePointAt(index - 2) ?? 0) : low
    const cost = jsonBytesOf(code)
    if (used + cost > budget) break
    used += cost
    index -= pair ? 2 : 1
  }
  return index
}

/** A size for the cut line: `412 KB`, `1.5 MB`. */
export function sizeLabel(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`
  if (bytes < 999_500) return `${Math.round(bytes / 1000)} KB`
  return `${(bytes / 1_000_000).toFixed(1)} MB`
}

/** The line between the start and the end that a cut keeps. */
export function cutLine(bytes: number): string {
  return `\n[… ${sizeLabel(bytes)} cut …]\n`
}

/**
 * The JSON bytes of the longest cut line that a cut of a string of `bytes`
 * can get. A cut takes 1 to `bytes` bytes, and a smaller cut can have a
 * longer label: `690 B` is longer than `2 KB`. In each unit the label grows
 * with the size, so the top of each unit, up to `bytes`, is the longest.
 */
function longestLineBytes(bytes: number): number {
  let longest = 0
  for (const top of [999, 999_499, bytes]) {
    longest = Math.max(longest, innerJsonBytes(cutLine(Math.min(top, bytes))))
  }
  return longest
}

/** The JSON bytes of the inside of a string, with no quotes. */
function innerJsonBytes(text: string): number {
  return utf8Bytes(JSON.stringify(text)) - 2
}

/**
 * The string cut to keep at most `head` and `tail` JSON bytes of its start
 * and its end, with the cut line between them. Null when that keeps it all.
 */
function cutString(text: string, head: number, tail: number): string | null {
  const end = headEnd(text, head)
  const start = tailStart(text, tail, end)
  if (start <= end) return null
  const kept = text.slice(0, end) + text.slice(start)
  return (
    text.slice(0, end) +
    cutLine(utf8Bytes(text) - utf8Bytes(kept)) +
    text.slice(start)
  )
}

/**
 * The string cut to fit `room` JSON bytes with its cut line, keeping at
 * least 1 KiB. It leaves room for the longest cut line that the cut can
 * get, so the cut string is never over `room` unless it keeps only 1 KiB.
 */
function roomCut(text: string, bytes: number, room: number): string | null {
  const keep = Math.max(room - longestLineBytes(bytes), CUT_MIN_BYTES)
  const tail = Math.floor((keep * TAIL_PARTS) / (HEAD_PARTS + TAIL_PARTS))
  return cutString(text, keep - tail, tail)
}

/**
 * The name of the file of a cut string: the event type and the path, such
 * as `tool.result-output.txt`. A key of the path can hold any character, so
 * each `/`, control character, format character (a bidi control among
 * them) and line or paragraph separator becomes `_`, and the name stays
 * under the limit of a name of the file store.
 */
export function cutFileName(type: string, path: (string | number)[]): string {
  const base = [type, ...path]
    .join("-")
    .replace(/[/\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "_")
  return `${[...base].slice(0, 200).join("")}.txt`
}

/** A value of the event, with its key and the node that holds it. */
type Node = {
  value: unknown
  key: string | number
  parent: Node | null
}

/** A string that a cut can take, with the node that holds it. */
type Found = { node: Node; text: string }

/** A string that the cut picked, with its path and its JSON bytes. */
type Leaf = { path: (string | number)[]; text: string; bytes: number }

/** The keys from the root of the event to the node. */
function pathOf(node: Node): (string | number)[] {
  const path: (string | number)[] = []
  for (let at: Node | null = node; at?.parent != null; at = at.parent) {
    path.push(at.key)
  }
  return path.toReversed()
}

/**
 * Each string value of the event that can be 1 KiB or more, in the order
 * of the JSON. Keys are not values. It walks with a stack of its own, so a
 * deep event cannot overflow the call stack. It keeps the node of each
 * string, and the cut makes the path only of the strings that it picks:
 * a path of each string would cost the depth times the strings.
 */
function leaves(root: unknown): Found[] {
  const out: Found[] = []
  const stack: Node[] = [{ value: root, key: "", parent: null }]
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    const { value } = node
    if (typeof value === "string") {
      // A UTF-16 unit takes at most 3 bytes of UTF-8.
      if (value.length * 3 >= CUT_MIN_BYTES) out.push({ node, text: value })
    } else if (value !== null && typeof value === "object") {
      const items: [string | number, unknown][] = Array.isArray(value)
        ? [...value.entries()]
        : Object.entries(value)
      // The stack takes the last item first: push them in reverse.
      for (const [key, item] of items.toReversed()) {
        stack.push({ value: item, key, parent: node })
      }
    }
  }
  return out
}

function setAt(
  root: Record<string, unknown>,
  path: (string | number)[],
  text: string,
) {
  let node: unknown = root
  for (const key of path.slice(0, -1)) {
    node = (node as Record<string | number, unknown>)[key]
  }
  const last = path.at(-1)
  if (last !== undefined)
    (node as Record<string | number, unknown>)[last] = text
}

/** The bytes of one cut in the JSON of `cut`, with the id of its file. */
function cutEntryBytes(path: (string | number)[], bytes: number): number {
  return eventBytes({ path, bytes, file: FILE_PLACEHOLDER })
}

/**
 * The most bytes that a later cut leaves of its string at its least, with
 * its cut in the list: 1 KiB, the longest cut line, the cut and its comma.
 * A string that a cut cannot make smaller keeps all of its bytes.
 */
function leastBytes(leaf: Leaf, bytes: number): number {
  const cut = CUT_MIN_BYTES + longestLineBytes(bytes)
  return Math.min(leaf.bytes, cut + cutEntryBytes(leaf.path, bytes) + 1)
}

/**
 * Cuts an event over the size limit until it fits (spec 5.15). It cuts the
 * longest string first, then the next one, at most `MAX_CUTS` strings. A
 * cut keeps the start and the end of its string, 6 parts to 1, with the cut
 * line between them. The first cut keeps at most 48 KiB and 8 KiB, and at
 * most the room that the other strings leave whole. When that room is
 * under 1 KiB, it leaves about 1 KiB to each later string that it can cut.
 * A later cut keeps the room that is left, at least 1 KiB. A string under 1 KiB is never cut, a
 * cut never splits a character, and a cut that would not make the event
 * smaller is no cut. An event that still does not fit goes on with the
 * cuts that it got. Each `file` of the cut is null: the host fills it.
 */
export function cutEvent<T extends { type: string }>(
  event: T,
  limit = ENTRY_MAX_BYTES,
): CutOutcome<T> {
  // A UTF-16 unit of the JSON takes at most 3 bytes of UTF-8, so most
  // events skip the count of their bytes.
  const json = JSON.stringify(event)
  if (json.length * 3 <= limit) return { event, parts: [] }
  // The size of the event, kept up to date with each cut, so that the
  // work stays linear in the size of the event.
  let size = utf8Bytes(json)
  if (size <= limit) return { event, parts: [] }
  // A copy with JSON values only, as the store writes it.
  const copy = JSON.parse(json) as Record<string, unknown>
  const longest = leaves(copy)
    .map(({ node, text }) => ({ node, text, bytes: utf8Bytes(text) }))
    .filter((one) => one.bytes >= CUT_MIN_BYTES)
    .map((one) => ({ ...one, json: innerJsonBytes(one.text) }))
    .toSorted((a, b) => b.json - a.json)
    .slice(0, MAX_CUTS)
    .map(({ node, text, bytes, json }) => ({
      leaf: { path: pathOf(node), text, bytes: json } satisfies Leaf,
      bytes,
    }))
  const cuts: Cut[] = []
  const parts: CutPart[] = []
  // The bytes of `,"cut":[...]` in the event, with each file as an id: the
  // size of the list as it will be in the log.
  let listBytes = 0

  for (const [index, { leaf, bytes }] of longest.entries()) {
    if (size + listBytes <= limit) break
    const entry = cutEntryBytes(leaf.path, bytes)
    // `,"cut":[` and `]` with the first cut, a comma with each later one.
    const nextList = listBytes + entry + (cuts.length === 0 ? 9 : 1)
    // The room for this string, with its cut in the list.
    const room = limit - (size - leaf.bytes) - nextList
    let done: string | null
    if (parts.length === 0) {
      // The first cut keeps the room that the other strings leave whole.
      // When that is too little for a cut, it leaves to each later string
      // the least that its cut keeps, so that the event can fit after all
      // of them.
      let budget = room
      if (room < CUT_MIN_BYTES + longestLineBytes(bytes)) {
        for (const later of longest.slice(index + 1)) {
          budget += later.leaf.bytes - leastBytes(later.leaf, later.bytes)
        }
      }
      done = cutString(leaf.text, FIRST_HEAD_BYTES, FIRST_TAIL_BYTES)
      if (done === null || innerJsonBytes(done) > budget) {
        done = roomCut(leaf.text, bytes, budget)
      }
    } else {
      done = roomCut(leaf.text, bytes, room)
    }
    // A cut that keeps the whole string is no cut.
    if (done === null) continue
    // A cut whose string and cut take as much as the whole string, or more,
    // does not make the event smaller: the string keeps all of its text.
    const doneBytes = innerJsonBytes(done)
    if (doneBytes + nextList - listBytes >= leaf.bytes) continue
    setAt(copy, leaf.path, done)
    size += doneBytes - leaf.bytes
    listBytes = nextList
    cuts.push({ path: leaf.path, bytes, file: null })
    parts.push({ path: leaf.path, bytes, whole: leaf.text })
  }
  if (parts.length === 0) return { event, parts: [] }
  return { event: { ...copy, cut: cuts } as unknown as T, parts }
}

/**
 * The deepest nesting of objects and arrays that the runner stores. The
 * real ceiling is `JSON.stringify` of Bun, which throws at about 40,000
 * levels, and less where the stack is already deep. Each place that writes
 * the entry (the store, a frame, a copy) runs on a stack of its own, so
 * 1,000 is a margin that does not hang on any one of them.
 */
export const MAX_DEPTH = 1000

const nests = (value: unknown) => value !== null && typeof value === "object"

/**
 * Whether the value nests objects and arrays more than `max` levels deep.
 * It walks with its own stack and stops at the first level over, so a
 * value of any depth costs at most `max` steps down one branch. A cycle is
 * too deep too.
 */
export function tooDeep(value: unknown, max = MAX_DEPTH): boolean {
  // Only what nests goes on the stack: a list of 500,000 numbers took 180ms.
  const stack = nests(value) ? [{ value, level: 1 }] : []
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    if (next.level > max) return true
    const level = next.level + 1
    const { value: parent } = next
    for (const child of Array.isArray(parent)
      ? parent
      : Object.values(parent as object)) {
      if (nests(child)) stack.push({ value: child, level })
    }
  }
  return false
}

/**
 * Whether the store can write the value as JSON: it nests at most
 * `MAX_DEPTH` levels, and `JSON.stringify` does not throw (a BigInt, a
 * cycle). `JSON.stringify` is also the one thing that makes `cutEvent`
 * throw.
 */
export function writable(value: unknown): boolean {
  if (tooDeep(value)) return false
  try {
    JSON.stringify(value)
    return true
  } catch {
    return false
  }
}

/** Why the runner denied a call whose input is not `writable`. */
export function unwritableCall(toolName: string): string {
  return `The runner denied this ${toolName} call, and the owner did not see it: its input nests more than ${MAX_DEPTH} levels or is not JSON, so the runner cannot store it.`
}

/**
 * A result with an error, in place of a result that the store cannot
 * write. The turn must end with a result, so the runner never drops one.
 * Only `structuredOutput` and `usage` can nest, so the stand-in keeps the
 * rest: the reasons, the text and the spend. A stopped turn still shows as
 * stopped. The text can be long: the caller cuts the stand-in.
 */
export function standInResult(result: ResultEvent): ResultEvent {
  const success = result.status === "success"
  return {
    type: "result",
    status: success ? "error" : result.status,
    subtype: success ? "error_during_execution" : result.subtype,
    stopReason: result.stopReason,
    terminalReason: result.terminalReason,
    ...(typeof result.apiErrorStatus === "number"
      ? { apiErrorStatus: result.apiErrorStatus }
      : {}),
    totalCostUsd:
      typeof result.totalCostUsd === "number" ? result.totalCostUsd : null,
    costIsEstimate: true,
    // Measured as a field, so the stand-in stays within `MAX_DEPTH`.
    usage: writable({ usage: result.usage })
      ? result.usage
      : {
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheCreationTokens: 0,
          thinkingTokens: 0,
        },
    text: typeof result.text === "string" ? result.text : null,
    structuredOutput: null,
    errors: [
      ...result.errors.filter((one) => typeof one === "string"),
      "The result of the turn could not be stored.",
    ],
  }
}
