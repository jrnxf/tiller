// Finds a line of a file again after an edit. A `}` is on many lines, so the
// text of a line alone does not say which line it is: the lines round it do.
// A place that is not certain is no place. No React and no DOM.

/** A line of one file of a diff. */
export type FileRow = {
  /** The row in the diff. */
  index: number
  text: string
  /** The part of the diff. The file has lines between two parts. */
  part: number
}

/** Rows from `first` to `last`. */
export type Span = readonly [first: number, last: number]

const isBlank = (text: string) => text.trim() === ""
const indentOf = (text: string) => text.length - text.trimStart().length

/**
 * The outermost block round some rows: a function, a class, a test. Null when
 * the diff does not show all of it.
 */
function blockRound(rows: readonly FileRow[], [from, to]: Span): Span | null {
  const part = rows[from]?.part
  const least = Math.min(
    ...rows.flatMap(({ text }) => (isBlank(text) ? [] : [indentOf(text)])),
  )
  const isDeep = (text: string) => isBlank(text) || indentOf(text) > least
  /** The line opens a block. `}`, `} else {` and `</div>` do not. */
  const opens = (text: string) =>
    !isDeep(text) && /^\s*(?!<\/)[^\s})\]]/.test(text)
  let first = from
  while (!opens(rows[first]?.text ?? "")) {
    first -= 1
    if (rows[first]?.part !== part) return null
  }
  let last = first
  for (let at = first + 1; ; at += 1) {
    const row = rows[at]
    if (row === undefined || row.part !== part) {
      // The part ends here, and the block only when it is closed.
      if (last === first || isDeep(rows[last]?.text ?? "")) return null
      break
    }
    if (opens(row.text)) break
    if (!isBlank(row.text)) last = at
  }
  return last < to ? null : [first, last]
}

/** Each place where the rows of `span` are, line for line. */
function placesOf(
  old: readonly FileRow[],
  [first, last]: Span,
  rows: readonly FileRow[],
): number[] {
  const places: number[] = []
  for (let at = 0; at + last - first < rows.length; at += 1) {
    let step = 0
    while (
      first + step <= last &&
      rows[at + step]?.text === old[first + step]?.text &&
      rows[at + step]?.part === rows[at]?.part
    )
      step += 1
    if (first + step > last) places.push(at)
  }
  return places
}

/**
 * Takes the lines above a range (`by` is -1) or below it (1) one by one, until
 * the range is on one place only in the old rows. Gives the places in the
 * later rows with the same lines on that side. `certain` is false when the
 * part of the diff ends too early.
 */
function placesBy(
  old: readonly FileRow[],
  [first, last]: Span,
  now: readonly FileRow[],
  by: -1 | 1,
): { places: number[]; certain: boolean } {
  let places = placesOf(old, [first, last], now)
  let copies = placesOf(old, [first, last], old)
  const edge = by === -1 ? 0 : last - first
  for (let step = by; copies.length > 1; step += by) {
    const next = old[first + edge + step]
    if (next?.part !== old[first]?.part) return { places, certain: false }
    const has = (rows: readonly FileRow[]) => (at: number) => {
      const row = rows[at + edge + step]
      return row?.text === next?.text && row?.part === rows[at]?.part
    }
    places = places.filter(has(now))
    copies = copies.filter(has(old))
  }
  return { places, certain: true }
}

/**
 * The place of a range in a block that changed. Its first line says which
 * block it is, when no other block has the same one. Undefined when it is not
 * known which block it is now.
 */
function placeIn(
  old: readonly FileRow[],
  [head, end]: Span,
  [first, last]: Span,
  now: readonly FileRow[],
): number | null | undefined {
  const [place, more] = placesOf(old, [head, head], now)
  if (place === undefined || more !== undefined) return undefined
  if (placesOf(old, [head, head], old).length > 1) return undefined
  if (last === head) return place
  const block = blockRound(now, [place, place])
  if (block === null) return undefined
  if (first === end)
    return now[block[1]]?.text === old[end]?.text ? block[1] : null
  if (first === head || last === end) return undefined
  const inner = placeAfter(
    old.slice(head + 1, end),
    [first - head - 1, last - head - 1],
    now.slice(place + 1, block[1]),
  )
  return inner === null ? null : inner + place + 1
}

/**
 * The place of the first row of a range in the later rows, or null when it is
 * gone or not certain. A block that is there one time, line for line, has the
 * range, also at another place. Else the lines above and the lines below must
 * give the same place.
 */
export function placeAfter(
  old: readonly FileRow[],
  range: Span,
  now: readonly FileRow[],
): number | null {
  const block = blockRound(old, range)
  if (block !== null && placesOf(old, block, old).length === 1) {
    const [place, more] = placesOf(old, block, now)
    if (place !== undefined && more === undefined)
      return place + range[0] - block[0]
  }
  const inBlock = block === null ? undefined : placeIn(old, block, range, now)
  if (inBlock !== undefined) return inBlock
  const above = placesBy(old, range, now, -1)
  const below = placesBy(old, range, now, 1)
  if (!above.certain && !below.certain) return null
  const both = above.places.filter((at) => below.places.includes(at))
  const sure = [above, below].every(
    ({ places, certain }) => !certain || places.length === 1,
  )
  return sure ? (both[0] ?? null) : null
}
