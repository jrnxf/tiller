// The places of the Tree view of a thread (thread family spec 5.3): the
// parent on top, its child threads in rows of cards under it, and the
// subagents of a thread as lines under its card. The depth is 1 and a parent
// has at most 20 children, so one rule for a row gives the whole layout.

export type Box = { left: number; top: number; width: number; height: number }

export type FamilyLayout = {
  height: number
  parent: Box
  /**
   * The lines at the right of the parent card, from its earliest one. Null:
   * no room for them, so the parent card names their count.
   */
  parentLines: readonly Box[] | null
  children: readonly { card: Box; lines: readonly Box[] }[]
  /** The cards in one row. */
  columns: number
  /** One path for each line of the tree: two lines never lie on each other. */
  path: string
}

const PARENT = { width: 260, height: 52 }
const CARD = { height: 66, most: 250, least: 140, wrapped: 168 }
const LINE = 20
/** From a card to its first line. */
const LINES_GAP = 6
const LINE_INDENT = 20
const GAP = 14
/** The gap in the middle of an even row, where the line of the parent goes. */
const MIDDLE = 28
/** The room over a row of cards, with the line across in its middle. */
const RISE = 32
const PARENT_LINE = { indent: 30, least: 150, most: 230 }

/** The room of a row over the cards and the common gaps. */
const middleOf = (count: number) => (count % 2 === 0 ? MIDDLE - GAP : 0)

const rowWidth = (count: number, card: number) =>
  count * (card + GAP) - GAP + middleOf(count)

function columnsOf(count: number, width: number): number {
  if (rowWidth(count, CARD.least) <= width) return Math.max(1, count)
  // An even count keeps the middle free for the line to the next row.
  const pairs = Math.floor((width - MIDDLE + GAP) / (2 * (CARD.wrapped + GAP)))
  return Math.max(2, 2 * pairs)
}

export function familyLayout({
  width,
  parentLines,
  childLines,
}: {
  width: number
  /** The count of subagent lines of the parent. */
  parentLines: number
  /** The count of subagent lines of each child thread, in order. */
  childLines: readonly number[]
}): FamilyLayout {
  const center = width / 2
  const parentWidth = Math.min(PARENT.width, width)
  const parentRight = center + parentWidth / 2
  const linesLeft = parentRight + PARENT_LINE.indent
  const room = width - linesLeft >= PARENT_LINE.least
  const shown = room ? parentLines : 0
  // Many lines are higher than the card, so it stands in their middle.
  const headHeight = Math.max(PARENT.height, shown * LINE)
  const parent: Box = {
    left: center - parentWidth / 2,
    top: (headHeight - PARENT.height) / 2,
    width: parentWidth,
    height: PARENT.height,
  }
  const path: string[] = []
  const linesTop = (headHeight - shown * LINE) / 2
  const headLines = Array.from({ length: shown }, (_, index): Box => ({
    left: linesLeft,
    top: linesTop + index * LINE,
    width: Math.min(PARENT_LINE.most, width - linesLeft),
    height: LINE,
  }))
  const [firstLine] = headLines
  const lastLine = headLines.at(-1)
  if (firstLine !== undefined && lastLine !== undefined) {
    const x = linesLeft - 14
    const middle = headHeight / 2
    path.push(`M${parentRight} ${middle}H${x}`)
    if (firstLine !== lastLine) {
      path.push(`M${x} ${firstLine.top + LINE / 2}V${lastLine.top + LINE / 2}`)
    }
    for (const line of headLines) {
      path.push(`M${x} ${line.top + LINE / 2}H${linesLeft - 2}`)
    }
  }

  const columns = columnsOf(childLines.length, width)
  const cardWidth = Math.min(
    CARD.most,
    (width - middleOf(columns) - (columns - 1) * GAP) / columns,
  )
  const children: FamilyLayout["children"][number][] = []
  let bottom = headHeight
  let lastBus = headHeight
  for (let from = 0; from < childLines.length; from += columns) {
    const row = childLines.slice(from, from + columns)
    const bus = bottom + RISE / 2
    const top = bottom + RISE
    lastBus = bus
    const left = center - rowWidth(row.length, cardWidth) / 2
    for (const [index, lines] of row.entries()) {
      const middle = index >= row.length / 2 ? middleOf(row.length) : 0
      const card: Box = {
        left: left + index * (cardWidth + GAP) + middle,
        top,
        width: cardWidth,
        height: CARD.height,
      }
      const x = card.left + cardWidth / 2
      const side = Math.sign(Math.round(x - center))
      path.push(
        side === 0
          ? `M${center} ${bus}V${top}`
          : `M${center} ${bus}H${x - side * 7}Q${x} ${bus} ${x} ${bus + 7}V${top}`,
      )
      const boxes = Array.from({ length: lines }, (_, line): Box => ({
        left: card.left + LINE_INDENT,
        top: top + CARD.height + LINES_GAP + line * LINE,
        width: cardWidth - LINE_INDENT,
        height: LINE,
      }))
      const rail = card.left + 12
      const last = boxes.at(-1)
      if (last !== undefined) {
        path.push(`M${rail} ${top + CARD.height}V${last.top + LINE / 2 - 5}`)
      }
      for (const box of boxes) {
        const y = box.top + LINE / 2
        path.push(`M${rail} ${y - 5}Q${rail} ${y} ${rail + 5} ${y}H${box.left}`)
      }
      children.push({ card, lines: boxes })
    }
    const most = Math.max(...row)
    bottom = top + CARD.height + (most === 0 ? 0 : most * LINE + LINES_GAP)
  }
  if (childLines.length > 0) {
    path.push(`M${center} ${parent.top + PARENT.height}V${lastBus}`)
  }
  return {
    height: bottom,
    parent,
    parentLines: room ? headLines : null,
    children,
    columns,
    path: path.join(""),
  }
}
