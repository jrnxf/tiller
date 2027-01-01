// The child threads of a turn: the chat with one, its start, the wait for
// some, and a message that an agent or a watch sent.
import {
  type noticeFromOf,
  shortAge,
  type ChildChat,
  type ChildChatMessage,
  type ThreadNotice,
  type ThreadRow,
  type ThreadStep,
} from "@jrnxf/tiller/chat/client"
import { plainTitle } from "@jrnxf/tiller/chat/protocol"
import { childStateOf, type ChildState } from "@shared/thread/turn-words"
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  CircleStop,
  CircleX,
  Clock,
  GitFork,
  Hourglass,
  Mail,
  Minus,
  RotateCcw,
} from "lucide-react-native"
import { StyleSheet, View } from "react-native"

import { useClockValue } from "../home/clock"
import { WorkRing } from "../home/work-ring"
import { Icon } from "../ui/icon"
import { Press } from "../ui/press"
import { font, Text } from "../ui/text"
import { color, radius } from "../ui/theme"
import { useKept, useThreadParts } from "./context"
import { Opened, QuietLine, styles as lineStyles } from "./lines"
import { Markdown } from "./markdown"

import type { ReactNode } from "react"

/** The newest messages of a child chat that an open card shows first. */
const SHOWN = 6
/** A preview is one line. More of a long text costs time for nothing. */
const PREVIEW_CHARS = 200

/** The words of a Markdown text on one line, with no marks. */
const preview = (text: string) =>
  text
    .slice(0, PREVIEW_CHARS)
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(?:#+|[-*>]|\d+\.)\s+/gm, "")
    .replace(/[*`]/g, "")
    .replace(/\s+/g, " ")
    .trim()

/** The state of a child at the time of the page clock. Null for no summary yet. */
const useChildState = (child: ThreadRow | null): ChildState | null =>
  useClockValue((now) => (child === null ? null : childStateOf(child, now)))

function ChildMark({ state }: { state: ChildState | null }) {
  switch (state) {
    case null:
    case "running":
      return <WorkRing size={12} tone="live" />
    case "waiting":
      return <WorkRing size={12} tone="attn" />
    case "failed":
      return <Icon as={CircleX} size={13} tone="fail" />
    case "stopped":
      return <Icon as={CircleStop} size={13} />
    case "cut":
      return <Icon as={RotateCcw} size={13} />
    case "limit":
      return <Icon as={Clock} size={13} />
    case "ended":
      return <Icon as={Minus} size={13} />
    case "idle":
      return <Icon as={Check} size={13} tone="pass" />
  }
}

/** A card of a child thread. A press opens the chat, the arrow the thread. */
function ChildBox({
  title,
  line,
  thread,
  end,
  isOpen,
  onPress,
  children,
}: {
  title: string
  line: string
  thread: string | null
  end: ReactNode
  isOpen?: boolean
  onPress?: () => void
  children?: ReactNode
}) {
  const { openThread } = useThreadParts()
  const open = thread === null ? undefined : () => openThread(thread)
  return (
    <View style={styles.box}>
      <Press
        testID="open-child-thread"
        accessibilityLabel={`${title}. ${line}`}
        accessibilityState={isOpen === undefined ? {} : { expanded: isOpen }}
        disabled={onPress === undefined && open === undefined}
        onPress={onPress ?? open}
        style={styles.row}
      >
        <View style={styles.tile}>
          <Icon as={GitFork} size={16} tone="softFg" />
        </View>
        <View style={styles.words}>
          <Text look="step" numberOfLines={1} style={styles.title}>
            {title}
          </Text>
          <Text look="step" tone="mutedFg" numberOfLines={1}>
            {line}
          </Text>
        </View>
        {end}
        {onPress === undefined ? null : (
          <Icon as={isOpen ? ChevronDown : ChevronRight} size={13} />
        )}
      </Press>
      {isOpen ? (
        <Opened>
          <View style={styles.chat}>
            {children}
            {open === undefined ? null : (
              <Press
                testID="open-thread"
                onPress={open}
                style={styles.openThread}
              >
                <Text look="step" style={styles.title}>
                  Open the thread
                </Text>
                <Icon as={ArrowUpRight} size={13} tone="fg" />
              </Press>
            )}
          </View>
        </Opened>
      ) : null}
    </View>
  )
}

export function ChildChatCard({
  item,
  chat,
}: {
  item: string
  chat: ChildChat
}) {
  const { summaries } = useThreadParts()
  const [isOpen, setOpen] = useKept(`child:${item}:${chat.thread}`, false)
  const [isAll, setAll] = useKept(`child-all:${item}:${chat.thread}`, false)
  const summary = summaries.get(chat.thread) ?? null
  const last = chat.messages.at(-1)
  const age = useClockValue((now) =>
    last?.at == null ? "" : shortAge(now - last.at),
  )
  if (last === undefined) return null
  const isLive =
    chat.newest &&
    (summary?.state === "running" || summary?.state === "waiting")
  const isFailed =
    !isLive &&
    chat.messages.findLast((message) => message.by === "child")?.end ===
      "failed"
  // A child that runs again shows no end word beside its live mark.
  const endWord = isLive ? null : endWordOf(last)
  const shown = isAll ? chat.messages : chat.messages.slice(-SHOWN)
  const hidden = chat.messages.length - shown.length
  return (
    <ChildBox
      title={plainTitle(summary?.title ?? chat.title) ?? "A child thread"}
      line={
        isOpen
          ? chat.messages.length === 1
            ? "1 message"
            : `${chat.messages.length} messages`
          : `${endWord === null ? "" : `${endWord}. `}${last.by === "parent" ? "Parent: " : ""}${preview(last.text)}`
      }
      thread={chat.thread}
      isOpen={isOpen}
      onPress={() => setOpen(!isOpen)}
      end={
        isLive || isFailed ? (
          <ChildMark state={isLive ? (summary?.state ?? null) : "failed"} />
        ) : (
          <Text look="age" tone="mutedFg">
            {age}
          </Text>
        )
      }
    >
      {hidden > 0 ? (
        <Press
          testID="show-earlier"
          onPress={() => setAll(true)}
          style={styles.earlier}
        >
          <Text look="step" tone="mutedFg" style={styles.title}>
            {`Show ${hidden} earlier`}
          </Text>
        </Press>
      ) : null}
      {shown.map((message) => (
        <ChatMessage key={message.key} message={message} />
      ))}
    </ChildBox>
  )
}

/** The word before a message that ended a turn with no success. */
function endWordOf({ end }: ChildChatMessage): string | null {
  if (end === "failed") return "Failed"
  return end === "stopped" ? "Stopped" : null
}

function ChatMessage({ message }: { message: ChildChatMessage }) {
  const isParent = message.by === "parent"
  const endWord = endWordOf(message)
  return (
    <View style={[styles.message, isParent ? styles.parent : styles.child]}>
      {endWord === null ? null : (
        <Text
          look="step"
          tone={message.end === "failed" ? "fail" : "mutedFg"}
          style={styles.title}
        >
          {endWord}
        </Text>
      )}
      <Markdown size="note" text={message.text} />
    </View>
  )
}

/** The start of a child thread, and the wait for some. */
export function ChildStepRow({ step }: { step: ThreadStep }) {
  const { summaries } = useThreadParts()
  const { child } = step
  if (child === null) return null
  if (child.kind === "wait") {
    return (
      <View style={[lineStyles.line, styles.wait]}>
        <View style={lineStyles.icon}>
          <Icon as={Hourglass} size={14} />
        </View>
        <Text look="step" tone="mutedFg">
          {step.step.status === "running" ? "Waits for" : "Waited for"}
        </Text>
        {child.threads.map((id) => (
          <WaitedChild key={id} summary={summaries.get(id) ?? null} />
        ))}
      </View>
    )
  }
  return (
    <StartedChild
      child={child}
      summary={
        child.thread === null ? null : (summaries.get(child.thread) ?? null)
      }
    />
  )
}

function WaitedChild({ summary }: { summary: ThreadRow | null }) {
  const state = useChildState(summary)
  return (
    <View style={styles.waited}>
      <ChildMark state={state} />
      <Text look="step" tone="mutedFg" numberOfLines={1}>
        {plainTitle(summary?.title) ?? "A child thread"}
      </Text>
    </View>
  )
}

function StartedChild({
  child,
  summary,
}: {
  child: Exclude<NonNullable<ThreadStep["child"]>, { kind: "wait" }>
  summary: ThreadRow | null
}) {
  const childState = useChildState(summary)
  const state = child.failed ? "failed" : childState
  return (
    <ChildBox
      title={plainTitle(summary?.title ?? child.title) ?? "A child thread"}
      line={`Child thread · ${child.failed ? "Failed to start" : state === null ? "Starting" : stateWords[state]}`}
      thread={child.thread}
      end={<ChildMark state={state} />}
    />
  )
}

const stateWords: Record<ChildState, string> = {
  running: "Runs",
  waiting: "Waits on you",
  failed: "Failed",
  stopped: "Stopped",
  cut: "Cut",
  limit: "Limit",
  idle: "Done",
  ended: "Ended",
}

/** Who sent a message that is not of the owner. */
export function fromWords(
  from: NonNullable<ReturnType<typeof noticeFromOf>>,
  summaries: ReadonlyMap<string, ThreadRow>,
): string {
  switch (from.kind) {
    case "thread":
      return `From ${plainTitle(summaries.get(from.thread)?.title) ?? "a thread"}`
    case "watch":
      return `From the watch of #${from.number}`
    case "automation":
      return `From the automation ${from.name}`
    case "other":
      return "From another sender, not you"
  }
}

/** A message that another agent, a watch or an automation sent. */
export function NoticeRow({
  keepAs,
  notice,
}: {
  keepAs: string
  notice: ThreadNotice
}) {
  const { summaries } = useThreadParts()
  return (
    <QuietLine
      keepAs={keepAs}
      icon={Mail}
      oneLine
      detail={
        <View style={[styles.message, styles.child]}>
          <Markdown size="note" text={notice.text} />
        </View>
      }
    >
      {fromWords(notice.from, summaries)}
      {`  ${preview(notice.text)}`}
    </QuietLine>
  )
}

const styles = StyleSheet.create({
  box: {
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: radius.card,
    borderCurve: "continuous",
    backgroundColor: color.card,
    overflow: "hidden",
  },
  row: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  tile: {
    width: 32,
    height: 32,
    borderRadius: radius.button,
    backgroundColor: color.fill,
    alignItems: "center",
    justifyContent: "center",
  },
  words: { flex: 1 },
  title: { fontFamily: font.medium },
  chat: { paddingHorizontal: 12, paddingBottom: 6, gap: 6 },
  earlier: { minHeight: 32, justifyContent: "center", alignSelf: "center" },
  openThread: {
    minHeight: 40,
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 4,
  },
  message: {
    maxWidth: "88%",
    borderRadius: radius.button,
    borderCurve: "continuous",
    paddingHorizontal: 11,
    paddingVertical: 6,
  },
  child: {
    alignSelf: "flex-start",
    borderWidth: 1,
    borderColor: color.border,
  },
  parent: { alignSelf: "flex-end", backgroundColor: color.fill },
  wait: { flexWrap: "wrap" },
  waited: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 1,
  },
})
