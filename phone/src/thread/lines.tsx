import { failedLines } from "@shared/thread/turn-words"
// The quiet lines of a thread: an icon, one line of words, and what it opens.
import {
  ShieldCheck,
  Gauge,
  Minus,
  RefreshCw,
  Square,
  SquareTerminal,
  X,
  type LucideIcon,
} from "lucide-react-native"
import { Fragment, type ReactNode } from "react"
import { StyleSheet, View } from "react-native"
import Animated, { FadeIn } from "react-native-reanimated"

import { FirstLine, Icon } from "../ui/icon"
import { Press } from "../ui/press"
import { font, Text } from "../ui/text"
import { color, radius } from "../ui/theme"
import { useKept } from "./context"
import { CallDetail, Terminal } from "./detail"
import { openLink } from "./links"

import type { LineDetail, ThreadLine } from "@jrnxf/tiller/chat/client"

import type { ColorName } from "../ui/tokens"

const lineIcons: Record<ThreadLine["kind"], LucideIcon> = {
  stopped: Square,
  limit: Gauge,
  refusal: X,
  approved: ShieldCheck,
  denied: X,
  unanswered: Minus,
  skipped: Minus,
  taskDone: SquareTerminal,
  taskFailed: X,
  taskStop: Square,
  taskEnd: RefreshCw,
  mergeCancelled: Square,
  restartFailed: X,
  runnerLine: X,
}

/** The name of a task can be a command, whose backticks are its own. */
const taskLines: ReadonlySet<ThreadLine["kind"]> = new Set([
  "taskDone",
  "taskFailed",
  "taskStop",
  "taskEnd",
])

/** What a part shows when it opens. It fades in, and nothing else moves. */
export function Opened({ children }: { children: ReactNode }) {
  return (
    <Animated.View entering={FadeIn.duration(160)}>{children}</Animated.View>
  )
}

/** The line height of the look "step". */
const LINE = 18

/**
 * One line. With `detail` it opens it under itself. With none it says all there
 * is, so it wraps. `keepAs` names the line in its thread, so an open one is
 * still open when the list draws it again.
 */
export function QuietLine({
  keepAs,
  icon,
  iconTone = "mutedFg",
  children,
  end,
  detail,
  oneLine = false,
}: {
  keepAs: string
  icon: LucideIcon
  iconTone?: ColorName
  children: ReactNode
  end?: ReactNode
  /** Drawn only while the line is open. */
  detail?: ReactNode
  oneLine?: boolean
}) {
  const [isOpen, setOpen] = useKept(keepAs, false)
  const isWhole = !oneLine && (isOpen || detail === undefined)
  const row = (
    <>
      <FirstLine height={LINE}>
        <Icon as={icon} size={14} tone={iconTone} />
      </FirstLine>
      <Text
        look="step"
        tone="mutedFg"
        numberOfLines={isWhole ? undefined : 1}
        style={styles.words}
      >
        {children}
      </Text>
      {end === undefined ? null : <FirstLine height={LINE}>{end}</FirstLine>}
    </>
  )
  if (detail === undefined) return <View style={styles.line}>{row}</View>
  return (
    <View>
      <Press
        testID="open-step"
        accessibilityState={{ expanded: isOpen }}
        onPress={() => setOpen(!isOpen)}
        style={styles.line}
      >
        {row}
      </Press>
      {isOpen ? (
        <Opened>
          <View style={styles.detail}>{detail}</View>
        </Opened>
      ) : null}
    </View>
  )
}

/** Text with its `code` parts on their ground. */
export function CodeSpans({ text }: { text: string }) {
  const parts = text.split("`")
  // An odd count of marks: they are part of the words.
  if (parts.length % 2 === 0) return text
  return parts.map((part, at) =>
    at % 2 === 0 ? (
      // The parts of one text never reorder.
      <Fragment key={at}>{part}</Fragment>
    ) : (
      <Text key={at} style={styles.code}>
        {part}
      </Text>
    ),
  )
}

function LineText({ line: { kind, text, link } }: { line: ThreadLine }) {
  const start = link === undefined ? -1 : text.indexOf(link.text)
  if (link === undefined || start === -1) {
    return taskLines.has(kind) ? text : <CodeSpans text={text} />
  }
  return (
    <>
      {text.slice(0, start)}
      <Text
        look="step"
        tone="mutedFg"
        accessibilityRole="link"
        onPress={() => openLink(link.url)}
        style={styles.link}
      >
        {link.text}
      </Text>
      {text.slice(start + link.text.length)}
    </>
  )
}

function Detail({ of }: { of: LineDetail }) {
  switch (of.kind) {
    case "terminal":
      return <Terminal view={of.view} foot={of.foot} />
    case "call":
      return <CallDetail step={of.step} foot={of.foot} />
    case "list":
      return of.items.map((item, at) => (
        // Two tasks can have one name, and the list never reorders.
        <Text key={at} look="step" tone="softFg">
          {item}
        </Text>
      ))
    case "text":
      return (
        <>
          {of.text === "" ? null : (
            <Text look="step" tone="softFg" selectable>
              {of.text}
            </Text>
          )}
          {of.foot === "" ? null : (
            <Text look="meta" tone="mutedFg">
              {of.foot}
            </Text>
          )}
        </>
      )
  }
}

/** A line of the conversation that is not a message. */
export function SystemLine({
  keepAs,
  line,
}: {
  keepAs: string
  line: ThreadLine
}) {
  const { detail } = line
  return (
    <QuietLine
      keepAs={keepAs}
      icon={lineIcons[line.kind]}
      iconTone={failedLines.has(line.kind) ? "fail" : "mutedFg"}
      detail={detail === undefined ? undefined : <Detail of={detail} />}
    >
      <LineText line={line} />
    </QuietLine>
  )
}

export const styles = StyleSheet.create({
  line: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    paddingVertical: 5,
  },
  words: { flex: 1 },
  detail: { gap: 6, paddingTop: 4, paddingBottom: 8 },
  code: {
    fontFamily: font.mono,
    fontSize: 12,
    lineHeight: 18,
    backgroundColor: color.fill,
    borderRadius: radius.mark,
  },
  link: { textDecorationLine: "underline" },
})
