// The subagents of a turn that runs, over the live row of the main agent:
// the title of each with the time of all its work, and under it what it does
// now with the time of that. Each row keeps its height while its line
// changes, and stays once the subagent is done, so nothing under it moves.
// All rows leave with the turn: its fold holds the steps then.
import {
  formatLiveDuration,
  type SubagentLine,
  type ThreadSubagent,
  type ThreadTurn,
} from "@jrnxf/tiller/chat/client"
import { holdLive, type LiveHold } from "@shared/thread/live-hold"
import { BotIcon } from "lucide-react"
import * as React from "react"

import { LiveStepRow, OutputClosedContext } from "./live-output"
import { cn } from "@/lib/utils"

const TONES: Partial<Record<SubagentLine["kind"], string>> = {
  waits: "text-attn",
  failed: "text-fail",
}

/** Whether two lines draw the same, but for the time of a clock. */
function sameLine(a: SubagentLine, b: SubagentLine): boolean {
  return (
    a.kind === b.kind &&
    a.verb === b.verb &&
    a.argument === b.argument &&
    (a.ms === null) === (b.ms === null)
  )
}

/**
 * The line of a subagent by the hold rule of the live row (`holdLive`), so a
 * burst of fast calls does not flicker. The words of a call that ended stay
 * for their time (`still`), with no light and no clock.
 */
function useLine({ line, still }: ThreadSubagent): SubagentLine {
  // The browser clock of the edge that the last timer woke for.
  const [clock, setClock] = React.useState(0)
  const [prev, setPrev] = React.useState<LiveHold<SubagentLine> | null>(null)
  const [stays, setStays] = React.useState<{
    key: string
    until: number
  } | null>(null)
  // oxlint-disable-next-line react/purity -- a line stamps the time it first draws, and its hold counts from it
  const now = Math.max(clock, Date.now())
  const stay =
    still === null
      ? null
      : stays?.key === still.line.key
        ? stays
        : { key: still.line.key, until: now + still.forMs }
  if (stay !== stays) setStays(stay)
  const stands = still !== null && stay !== null && now < stay.until
  const want = stands ? still.line : line
  const { state, wakeAt } = holdLive(
    prev,
    { key: want.key, value: want, kind: "label" },
    now,
    sameLine,
  )
  if (state !== prev) setPrev(state)
  const until = stands ? stay.until : null
  const wake =
    wakeAt === null || until === null
      ? (wakeAt ?? until)
      : Math.min(wakeAt, until)
  React.useEffect(() => {
    if (wake === null) return
    // One millisecond late, so the clock is past the edge when it draws.
    const timer = setTimeout(
      () => setClock(Math.max(Date.now(), wake + 1)),
      Math.max(0, wake - Date.now() + 1),
    )
    return () => clearTimeout(timer)
  }, [wake])
  const { key, value, since } = state.shown
  if (key === want.key) return want
  // A call that holds past its end has no light and no clock. "Thinking"
  // keeps both until the next line shows, so they do not blink before each
  // call. `value` has the time of its first draw.
  const ms =
    value.kind === "thinking" && value.ms !== null
      ? value.ms + Math.max(0, now - since)
      : null
  return { ...value, ms }
}

function SubagentRow({ subagent }: { subagent: ThreadSubagent }) {
  const line = useLine(subagent)
  return (
    <div data-slot="thread-subagent" className="flex flex-col">
      <div className="grid h-[22px] w-full grid-cols-[0.875rem_minmax(0,1fr)_auto_0.75rem] items-center gap-2 text-ui text-muted-foreground">
        <BotIcon aria-hidden className="size-3.5" />
        <span className="min-w-0 truncate text-left text-foreground">
          {subagent.title}
        </span>
        <span className="meta-size whitespace-nowrap num">
          {formatLiveDuration(subagent.ms)}
        </span>
      </div>
      {/* The rail stands under the middle of the icon. */}
      {/* oxlint-disable-next-line shadcn/no-arbitrary-values -- half the icon, less half the line: the words stand under the title */}
      <div className="ml-[calc(0.4375rem-0.5px)] border-l pl-[calc(0.9375rem-0.5px)]">
        <LiveStepRow
          verb={line.verb}
          argument={line.argument}
          ms={line.ms ?? 0}
          quiet={
            line.ms === null ||
            (line.kind !== "call" && line.kind !== "thinking")
          }
          clock={line.ms !== null}
          tone={TONES[line.kind]}
        />
      </div>
    </div>
  )
}

/**
 * The rows that the turn draws. A label of the live row that holds past the
 * end of the turn keeps them, so all of them leave in one frame.
 */
export function useSubagentRows(
  { running, subagents }: ThreadTurn,
  holding: boolean,
): readonly ThreadSubagent[] {
  const [last, setLast] = React.useState(subagents)
  if (running && last !== subagents) setLast(subagents)
  if (running) return subagents
  return holding ? last : []
}

export function LiveSubagents({
  subagents,
  over,
}: {
  subagents: readonly ThreadSubagent[]
  /** The turn ended. */
  over: boolean
}) {
  const count = subagents.length
  // Rows in the first draw of the turn, as a thread opens, show at once.
  const [first] = React.useState(() => new Set(subagents.map(({ id }) => id)))
  // The view turns the height that leaves into room, so the reply above the
  // rows stays in its place.
  const drew = React.useRef(false)
  const closedRef = React.use(OutputClosedContext)
  React.useLayoutEffect(() => {
    if (over && count === 0 && drew.current && closedRef !== null) {
      closedRef.current = true
      // With `EndRoom` the height can stay the same. The view then sees no
      // change that unsets it, so it goes after the paint of this frame.
      requestAnimationFrame(() =>
        setTimeout(() => {
          closedRef.current = false
        }),
      )
    }
    drew.current = count > 0
  }, [over, count, closedRef])
  if (count === 0) return null
  return (
    <div
      data-slot="thread-subagents"
      className={cn(
        // oxlint-disable-next-line shadcn/no-arbitrary-values -- the gap over the first row opens with it, as the one of the live row
        "flex flex-col transition-[margin-top] duration-220 ease-out-strong motion-reduce:transition-none",
        first.size === 0 && "starting:-mt-2",
      )}
    >
      {subagents.map((subagent, index) => (
        <div
          key={subagent.id}
          className={cn(
            // oxlint-disable-next-line shadcn/no-arbitrary-values -- a row opens as the live row does: its height and its fade
            "grid grid-rows-[1fr] transition-[grid-template-rows,opacity] duration-220 ease-out-strong motion-reduce:transition-none",
            !first.has(subagent.id) &&
              "starting:grid-rows-[0fr] starting:opacity-0",
          )}
        >
          <div className="min-h-0 overflow-hidden">
            <div className={cn(index > 0 && "pt-1.5")}>
              <SubagentRow subagent={subagent} />
            </div>
          </div>
        </div>
      ))}
    </div>
  )
}

/**
 * The height that a turn gets as its rows leave: the line under the answer
 * (1.875rem) and the end lines, each with the gap over it. The rows are 44px
 * with 0.375rem between them, under a gap of 0.5rem. The text of an end line
 * and of a row has its size in px, so the room is a sum of px and rem.
 */
function roomOf(rows: number, lines: number): string {
  const line = "(0.75rem + max(18px, 0.875rem))"
  return `(1.375rem + ${lines} * ${line} - ${rows} * 44px - ${rows - 1} * 0.375rem)`
}

/** The room of one subagent that got one new message, 38px. */
const MOST_ROOM = roomOf(1, 2)

/**
 * Room under the live rows for what takes the place of the rows as the turn
 * ends: the line under the answer, and an end line for each subagent of the
 * background. One subagent needs 8px more than its two rows, and one that
 * got a new message has two end lines. With no room, the text above jumped
 * up by that much in the last frame. It opens with the rows, so it adds no
 * move of its own. Most turns with two or more need none. More messages add
 * no more room: a gap that grows looks worse than a small move at the end.
 *
 * It closes with the time and the curve of a row that opens, and stays at 0px
 * after that. A room that left in one frame made the page shorter before the
 * row made it taller, and the view took that for a reader who scrolls up.
 */
export function EndRoom({
  subagents,
}: {
  subagents: readonly ThreadSubagent[]
}) {
  // As the rows: a room in the first draw of the turn shows at once.
  const [first] = React.useState(subagents.length > 0)
  if (subagents.length === 0) return null
  const lines = subagents.reduce((sum, { endLines }) => sum + endLines, 0)
  const room = `clamp(0px, ${roomOf(subagents.length, lines)}, ${MOST_ROOM})`
  return (
    <div
      aria-hidden
      data-slot="thread-end-room"
      style={{ "--room": room } as React.CSSProperties}
      className={cn(
        // oxlint-disable-next-line shadcn/no-arbitrary-values -- the room is a sum of rows, and only its height moves
        "-mt-2 h-(--room) transition-[height] duration-220 ease-out-strong motion-reduce:transition-none",
        !first && "starting:h-0",
      )}
    />
  )
}
