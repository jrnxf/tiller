// The step that runs now, under the text, where new text comes.
import { formatLiveDuration, type LiveRow } from "@jrnxf/tiller/chat/client"
import { holdLive, type LiveHold } from "@shared/thread/live-hold"
import {
  drawnRow,
  liveDraw,
  liveWant,
  sameWords,
  type LiveDraw,
} from "@shared/thread/live-want"
import { useEffect, useLayoutEffect, useState } from "react"
import { StyleSheet, View } from "react-native"
import Animated from "react-native-reanimated"

import { Text } from "../ui/text"

import type { ThreadTurn } from "@jrnxf/tiller/chat/client"

/**
 * The live row by the hold rule of `holdLive`: a label stays long enough to
 * read. A timer draws the row again when the state that waits can show.
 */
export function useLiveRow(turn: ThreadTurn): LiveDraw {
  const [clock, setClock] = useState(0)
  const [prev, setPrev] = useState<LiveHold<LiveRow | null> | null>(null)
  // oxlint-disable-next-line react/purity -- a label stamps the time it first draws, and its hold counts from it
  const now = Math.max(clock, Date.now())
  const want = liveWant(turn)
  const { state, wakeAt } = holdLive(prev, want, now, sameWords)
  if (state !== prev) setPrev(state)
  useEffect(() => {
    if (wakeAt === null) return
    // One millisecond late, so the clock is past the edge when it draws.
    const timer = setTimeout(
      () => setClock(Math.max(Date.now(), wakeAt + 1)),
      Math.max(0, wakeAt - Date.now() + 1),
    )
    return () => clearTimeout(timer)
  }, [wakeAt])
  // The hold counts from the frame that paints the label.
  const { key: shownKey, kind: shownKind } = state.shown
  useLayoutEffect(() => {
    if (shownKind !== "label") return
    const frame = requestAnimationFrame(() => {
      const at = Date.now()
      setPrev((p) =>
        p === null || p.shown.key !== shownKey || at <= p.shown.since
          ? p
          : { ...p, shown: { ...p.shown, since: at } },
      )
    })
    return () => cancelAnimationFrame(frame)
  }, [shownKey, shownKind])
  return liveDraw(state, want)
}

/**
 * "Run bun test  5s". In a quiet gap the row fades and keeps its place, so the
 * next step takes it with no move.
 */
export function LiveStep({ draw: { mode, row } }: { draw: LiveDraw }) {
  const [last, setLast] = useState(row)
  const drawn = drawnRow(last, row)
  if (drawn !== last) setLast(drawn)
  if ((mode !== "live" && mode !== "slot") || drawn === null) return null
  return (
    <Animated.View
      accessibilityElementsHidden={mode === "slot"}
      style={[
        styles.row,
        {
          opacity: mode === "live" ? 1 : 0,
          transitionProperty: "opacity",
          transitionDuration: 180,
        },
      ]}
    >
      <Text look="step" tone="mutedFg" numberOfLines={1} style={styles.words}>
        {drawn.verb}
        {drawn.argument === "" ? null : (
          <Text look="step"> {drawn.argument}</Text>
        )}
      </Text>
      <View>
        <Text look="age" tone="mutedFg">
          {formatLiveDuration(drawn.ms)}
        </Text>
      </View>
    </Animated.View>
  )
}

const styles = StyleSheet.create({
  row: { minHeight: 28, flexDirection: "row", alignItems: "center", gap: 8 },
  words: { flex: 1 },
})
