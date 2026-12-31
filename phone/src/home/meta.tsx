// The line over a title: the machine, the repository and the age.
import {
  clockTime,
  repositoryLabel,
  shortAge,
  thinStatusOf,
  type OpenCard,
  type ListThread,
} from "@jrnxf/tiller/chat/client"
import { markHue, markLetters } from "@shared/threads/mark-view"
import { Monitor, SquareDashed, WifiOff } from "lucide-react-native"
import { memo } from "react"
import { DynamicColorIOS, StyleSheet, View } from "react-native"

import { Icon } from "../ui/icon"
import { oklch } from "../ui/oklch"
import { font, Text } from "../ui/text"
import { color, radius, space } from "../ui/theme"
import { useClockValue } from "./clock"
import { wakeText, type HomeMachine, type ThreadItem } from "./rows"
import { WorkRing } from "./work-ring"

import type { ReactNode } from "react"

const markColors = new Map<
  number,
  {
    back: ReturnType<typeof DynamicColorIOS>
    text: ReturnType<typeof DynamicColorIOS>
  }
>()

function colorsOf(hue: number) {
  const old = markColors.get(hue)
  if (old !== undefined) return old
  const made = {
    back: DynamicColorIOS({
      light: oklch(0.93, 0.04, hue),
      dark: oklch(0.33, 0.06, hue),
    }),
    text: DynamicColorIOS({
      light: oklch(0.42, 0.12, hue),
      dark: oklch(0.86, 0.08, hue),
    }),
  }
  markColors.set(hue, made)
  return made
}

/** The two letters of a repository on its own color. `large`: in a list. */
export const RepoMark = memo(function RepoMark({
  label,
  large = false,
}: {
  label: string
  large?: boolean
}) {
  const { back, text } = colorsOf(markHue(label))
  return (
    <View
      style={[
        styles.mark,
        large && styles.largeMark,
        { backgroundColor: back },
      ]}
    >
      <Text
        allowFontScaling={false}
        style={[styles.letters, large && styles.largeLetters, { color: text }]}
      >
        {markLetters(label)}
      </Text>
    </View>
  )
})

/** The machine and the repository. `start`: a part before them. */
export function MetaLine({
  machine,
  thread,
  start,
  end,
}: {
  machine: HomeMachine
  thread: ListThread
  start?: ReactNode
  end: ReactNode
}) {
  const label = repositoryLabel(thread.summary.place)
  return (
    <View style={styles.line}>
      {start}
      <Icon as={machine.isOff ? WifiOff : Monitor} size={13} />
      <Text look="meta" tone="mutedFg" numberOfLines={1} style={styles.machine}>
        {machine.name}
      </Text>
      {label === null ? (
        <Icon as={SquareDashed} size={13} />
      ) : (
        <RepoMark label={label} />
      )}
      <Text look="meta" tone="mutedFg" numberOfLines={1} style={styles.place}>
        {label ?? "No project"}
      </Text>
      {end}
    </View>
  )
}

/** How long the card waits. */
export function CardAge({ thread }: { thread: ListThread }) {
  const { stateSince, lastAt } = thread.summary
  const age = useClockValue((now) =>
    shortAge(now - (stateSince ?? lastAt ?? now)),
  )
  return (
    <Text look="age" tone="mutedFg">
      {age}
    </Text>
  )
}

const statusText = (
  { machine, section, thread }: ThreadItem,
  openCard: OpenCard | null,
  now: number,
): string => {
  const { summary } = thread
  if (section === "snoozed" && summary.snooze != null) {
    return wakeText(summary.snooze.until, now)
  }
  // The time counts only while the machine says that the agent works.
  if (machine.isOff && summary.state === "running") {
    return machine.heardAt === null ? "" : clockTime(new Date(machine.heardAt))
  }
  return thinStatusOf(summary, openCard, now)?.text ?? ""
}

/** The state of a row, at its right. */
export function RowStatus({ item }: { item: ThreadItem }) {
  const text = useClockValue((now) => statusText(item, item.openCard, now))
  const isLive = item.thread.summary.state === "running" && !item.machine.isOff
  if (isLive) {
    return (
      <View style={styles.live}>
        <WorkRing size={12} tone="live" />
        <Text look="meta" tone="live" style={styles.count}>
          {text}
        </Text>
      </View>
    )
  }
  return (
    <Text look="age" tone="mutedFg">
      {text}
    </Text>
  )
}

const styles = StyleSheet.create({
  line: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.metaGap,
    minHeight: 18,
  },
  mark: {
    width: 14,
    height: 14,
    borderRadius: radius.mark,
    alignItems: "center",
    justifyContent: "center",
    marginLeft: 1,
  },
  letters: {
    fontFamily: font.monoMedium,
    fontSize: 7.5,
    lineHeight: 10,
    letterSpacing: -0.2,
  },
  largeMark: { width: 18, height: 18, marginLeft: 0 },
  largeLetters: { fontSize: 9.5, lineHeight: 13 },
  machine: { flexShrink: 0, maxWidth: "45%" },
  place: { flex: 1 },
  live: { flexDirection: "row", alignItems: "center", gap: 5 },
  count: { fontVariant: ["tabular-nums"], color: color.live },
})
