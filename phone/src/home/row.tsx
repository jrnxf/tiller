import {
  bandOf,
  inTurn,
  isQuiet,
  isSnoozed,
  repositoryLabel,
  taskMark,
  titleOf,
  type OwnerLabel,
  type PullRequestChip,
  type WorkLine,
} from "@jrnxf/tiller/chat/client"
import { ListChecks } from "lucide-react-native"
import { memo } from "react"
import { StyleSheet, useWindowDimensions, View } from "react-native"

import { Icon } from "../ui/icon"
import { PressRow } from "../ui/press"
import { font, Text } from "../ui/text"
import { color, radius } from "../ui/theme"
import { pickSnooze, settle, unsettle, wake } from "./actions"
import { rowBox } from "./boxes"
import { useSlowNow } from "./clock"
import { MetaLine, RowStatus } from "./meta"
import { isSettledRow, type ThreadItem } from "./rows"
import { useStage } from "./stage"
import { SwipeRow, swipeWords, type SwipeAction } from "./swipe-row"
import { ThreadMenu } from "./thread-menu"
import { WorkRing } from "./work-ring"

import type { ColorName } from "../ui/tokens"

const chips: Record<
  OwnerLabel["who"],
  { back: ColorName; tone: ColorName; ring: boolean }
> = {
  you: { back: "attnSoft", tone: "attn", ring: false },
  agent: { back: "liveSoft", tone: "live", ring: true },
  ci: { back: "fill", tone: "softFg", ring: true },
  ready: { back: "passSoft", tone: "pass", ring: false },
  none: { back: "fill", tone: "mutedFg", ring: false },
}

const pullRequestTones: Record<PullRequestChip["state"], ColorName> = {
  merged: "merged",
  failed: "fail",
  running: "live",
  ready: "pass",
}

function OwnerChip({ owner, isOff }: { owner: OwnerLabel; isOff: boolean }) {
  const chip = chips[isOff ? "none" : owner.who]
  return (
    <View style={[styles.chip, { backgroundColor: color[chip.back] }]}>
      {chip.ring ? <WorkRing tone={chip.tone} /> : null}
      <Text look="label" tone={chip.tone}>
        {owner.label}
      </Text>
    </View>
  )
}

function PullRequests({ line, isOff }: { line: WorkLine; isOff: boolean }) {
  if (line.kind === "pull-request") {
    const { number, state, text } = line.chip
    return (
      <Text look="note" tone="mutedFg" numberOfLines={1} style={styles.work}>
        <Text look="note" tone="softFg" style={styles.number}>
          {`#${number}`}
        </Text>{" "}
        <Text look="note" tone={isOff ? "mutedFg" : pullRequestTones[state]}>
          {text}
        </Text>
      </Text>
    )
  }
  if (line.kind === "pull-requests") {
    return (
      <Text look="note" tone="mutedFg" numberOfLines={1} style={styles.work}>
        {line.text}
      </Text>
    )
  }
  return null
}

/** What a swipe does now. The last one is also the full swipe. */
function swipeActions(item: ThreadItem, now: number): SwipeAction[] {
  if (item.machine.isOff) return []
  if (isSettledRow(item))
    return [{ kind: "unsettle", run: () => unsettle(item) }]
  const rest: SwipeAction[] = isSnoozed(item.thread, now)
    ? [{ kind: "wake", run: () => wake(item) }]
    : [{ kind: "snooze", run: (done) => pickSnooze(item, done) }]
  // A turn that runs would bring the thread back at once.
  return inTurn(item.thread.summary)
    ? rest
    : [...rest, { kind: "settle", run: () => settle(item) }]
}

export const ThreadRow = memo(function ThreadRow({
  item,
  onOpen,
}: {
  item: ThreadItem
  onOpen: (item: ThreadItem) => void
}) {
  const stage = useStage()
  const { fontScale } = useWindowDimensions()
  const now = useSlowNow(30_000)
  const { machine, openCard, seenSeq, section, thread } = item
  const { summary } = thread
  const { owner, work } = bandOf({ summary, seenSeq, openCard, now })
  const pullRequests = work.find(
    ({ kind }) => kind === "pull-request" || kind === "pull-requests",
  )
  const isLabeled = pullRequests !== undefined || owner.who === "agent"
  const tasks = taskMark(summary.tasks)
  const isSoft = machine.isOff || section === "snoozed" || section === "settled"
  const title = titleOf(summary)
  const actions = swipeActions(item, now)
  return (
    <SwipeRow
      rowKey={item.key}
      stays={section === "found"}
      isShort={!isLabeled && tasks === null}
      actions={actions}
    >
      <ThreadMenu item={item}>
        {(arm) => (
          <PressRow
            testID="open-thread"
            accessibilityLabel={[
              title,
              isLabeled ? owner.label : null,
              pullRequests !== undefined && "text" in pullRequests
                ? pullRequests.text
                : pullRequests?.kind === "pull-request"
                  ? `Pull request ${pullRequests.chip.number}, ${pullRequests.chip.text}`
                  : null,
              tasks,
              machine.isOff ? machine.offWords : machine.name,
            ]
              .filter(Boolean)
              .join(". ")}
            accessibilityActions={actions.map(({ kind }) => ({
              name: kind,
              label: swipeWords[kind],
            }))}
            onAccessibilityAction={({ nativeEvent }) =>
              actions
                .find(({ kind }) => kind === nativeEvent.actionName)
                ?.run(() => undefined)
            }
            onPressIn={arm}
            onPress={() => {
              if (!stage.closeSwiped()) onOpen(item)
            }}
            style={rowBox}
          >
            <MetaLine
              machine={machine}
              label={repositoryLabel(summary.place)}
              end={<RowStatus item={item} />}
            />
            <Text
              look="rowTitle"
              tone={isSoft ? "softFg" : isQuiet(summary) ? "mutedFg" : "fg"}
              numberOfLines={fontScale > 1.2 ? 2 : 1}
            >
              {title}
            </Text>
            {isLabeled || tasks !== null ? (
              <View style={styles.line}>
                {isLabeled ? (
                  <OwnerChip owner={owner} isOff={machine.isOff} />
                ) : null}
                {tasks === null ? null : (
                  <View style={styles.tasks}>
                    <Icon as={ListChecks} size={13} />
                    <Text look="meta" tone="mutedFg">
                      {tasks}
                    </Text>
                  </View>
                )}
                {pullRequests === undefined ? null : (
                  <PullRequests line={pullRequests} isOff={machine.isOff} />
                )}
              </View>
            ) : null}
          </PressRow>
        )}
      </ThreadMenu>
    </SwipeRow>
  )
})

const styles = StyleSheet.create({
  line: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 8,
    rowGap: 4,
    marginTop: 5,
  },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    minHeight: 20,
    paddingHorizontal: 7,
    borderRadius: radius.chip,
    borderCurve: "continuous",
  },
  work: { flexShrink: 1 },
  number: { fontFamily: font.strong },
  tasks: { flexDirection: "row", alignItems: "center", gap: 4 },
})
