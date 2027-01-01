// The subagents of a turn that runs, over the live row of the main agent: the
// title of each with the time of its work, and under it what it does now. It
// is the part of the web app in live-subagents.tsx. All rows leave with the
// turn: its fold holds the steps then.
import {
  formatLiveDuration,
  type SubagentLine,
  type ThreadSubagent,
  type ThreadTurn,
} from "@jrnxf/tiller/chat/client"
import { holdLive, type LiveHold } from "@shared/thread/live-hold"
import { Bot } from "lucide-react-native"
import { useEffect, useState } from "react"
import { StyleSheet, View } from "react-native"

import { Icon } from "../ui/icon"
import { Text } from "../ui/text"
import { color } from "../ui/theme"

import type { ColorName } from "../ui/tokens"

const tones: Partial<Record<SubagentLine["kind"], ColorName>> = {
  waits: "attn",
  failed: "fail",
}

/** Whether two lines draw the same, but for the time of a clock. */
const isSameLine = (a: SubagentLine, b: SubagentLine) =>
  a.kind === b.kind &&
  a.verb === b.verb &&
  a.argument === b.argument &&
  (a.ms === null) === (b.ms === null)

/**
 * The line of a subagent by the hold rule of the live row, so a burst of fast
 * calls does not flicker. The words of a call that ended stay for their time
 * (`still`), with no clock.
 */
function useLine({ line, still }: ThreadSubagent): SubagentLine {
  const [clock, setClock] = useState(0)
  const [prev, setPrev] = useState<LiveHold<SubagentLine> | null>(null)
  const [stays, setStays] = useState<{ key: string; until: number } | null>(
    null,
  )
  // oxlint-disable-next-line react/purity -- a line stamps the time it first draws, and its hold counts from it
  const now = Math.max(clock, Date.now())
  const stay =
    still === null
      ? null
      : stays?.key === still.line.key
        ? stays
        : { key: still.line.key, until: now + still.forMs }
  if (stay !== stays) setStays(stay)
  const isStill = still !== null && stay !== null && now < stay.until
  const want = isStill ? still.line : line
  const { state, wakeAt } = holdLive(
    prev,
    { key: want.key, value: want, kind: "label" },
    now,
    isSameLine,
  )
  if (state !== prev) setPrev(state)
  const wakes = [wakeAt, isStill ? stay.until : null].filter(
    (at) => at !== null,
  )
  const wake = wakes.length === 0 ? null : Math.min(...wakes)
  useEffect(() => {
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
  // A call that holds past its end has no clock. "Thinking" keeps its own
  // until the next line shows, so it does not blink before each call.
  const ms =
    value.kind === "thinking" && value.ms !== null
      ? value.ms + Math.max(0, now - since)
      : null
  return { ...value, ms }
}

function SubagentRow({ subagent }: { subagent: ThreadSubagent }) {
  const line = useLine(subagent)
  return (
    <View>
      <View style={styles.row}>
        <Icon as={Bot} size={14} />
        <Text look="step" numberOfLines={1} style={styles.words}>
          {subagent.title}
        </Text>
        <Text look="age" tone="mutedFg">
          {formatLiveDuration(subagent.ms)}
        </Text>
      </View>
      <View style={[styles.row, styles.line]}>
        <Text
          look="step"
          tone={tones[line.kind] ?? "mutedFg"}
          numberOfLines={1}
          style={styles.words}
        >
          {line.verb}
          {line.argument === "" ? null : line.kind === "call" ? (
            <Text look="step"> {line.argument}</Text>
          ) : (
            ` ${line.argument}`
          )}
        </Text>
        {line.ms === null ? null : (
          <Text look="age" tone="mutedFg">
            {formatLiveDuration(line.ms)}
          </Text>
        )}
      </View>
    </View>
  )
}

/**
 * The rows that the turn draws. A label of the live row that holds past the
 * end of the turn keeps them, so all of them leave in one frame.
 */
export function useSubagentRows(
  { running, subagents }: ThreadTurn,
  isHolding: boolean,
): readonly ThreadSubagent[] {
  const [last, setLast] = useState(subagents)
  if (running && last !== subagents) setLast(subagents)
  if (running) return subagents
  return isHolding ? last : []
}

export function LiveSubagents({
  subagents,
}: {
  subagents: readonly ThreadSubagent[]
}) {
  if (subagents.length === 0) return null
  return (
    <View style={styles.rows}>
      {subagents.map((subagent) => (
        <SubagentRow key={subagent.id} subagent={subagent} />
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  rows: { gap: 6 },
  row: { minHeight: 24, flexDirection: "row", alignItems: "center", gap: 8 },
  // The rule stands under the middle of the icon.
  line: {
    marginLeft: 6.5,
    paddingLeft: 14.5,
    borderLeftWidth: 1,
    borderLeftColor: color.border,
  },
  words: { flex: 1 },
})
