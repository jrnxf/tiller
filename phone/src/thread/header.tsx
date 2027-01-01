// The title of a thread with its place and its state, and the menu next to it.
import {
  inTurn,
  isSnoozed,
  pullRequestPanel,
  pullRequestRowWord,
  repositoryLabel,
  REST_WORDS,
  type runningTurnStart,
  shortAge,
  snoozeTimes,
  type OpenCard,
  type ThreadStatus,
} from "@jrnxf/tiller/chat/client"
import { memo } from "react"
import { StyleSheet, useWindowDimensions, View } from "react-native"

import {
  archive,
  copyLink,
  remove,
  rename,
  settle,
  snooze,
  unsettle,
  wake,
} from "../home/actions"
import { RepoMark } from "../home/meta"
import { isSettledRow, type ThreadItem } from "../home/rows"
import { WorkRing } from "../home/work-ring"
import { Text } from "../ui/text"
import { openLink } from "./links"

import type { NativeStackNavigationOptions } from "expo-router"

import type { ColorName } from "../ui/tokens"

type HeaderItems = ReturnType<
  NonNullable<NativeStackNavigationOptions["unstable_headerRightItems"]>
>

const say = (text: string, tone: ColorName) => ({
  text,
  tone,
  isWorking: false,
})

/** The state in one word, and a time while the agent works. */
export function stateWords(
  status: ThreadStatus,
  card: OpenCard | null,
  isOff: boolean,
): { text: string; tone: ColorName; isWorking: boolean } {
  if (isOff) return say("Offline", "mutedFg")
  switch (status.kind) {
    case "working":
      return {
        text: status.ms === null ? "Working" : shortAge(status.ms),
        tone: "live",
        isWorking: true,
      }
    case "approval":
      return say(
        card?.kind === "approval" && card.plan !== undefined
          ? "Plan"
          : "Approval",
        "attn",
      )
    case "question":
      return say("Question", "attn")
    case "waiting":
      return say("Waits on you", "attn")
    case "failed":
      return say("Failed", "fail")
    case "done":
    case "stopped":
    case "cut":
    case "limit":
      return say(REST_WORDS[status.kind], "mutedFg")
  }
}

export const HeaderTitle = memo(function HeaderTitle({
  title,
  place,
  machine,
  state,
  tone,
  isWorking,
}: {
  title: string
  /** The repository, or null with no project. */
  place: string | null
  machine: string
  /** Null before the thread is here. */
  state: string | null
  tone: ColorName
  isWorking: boolean
}) {
  const { width } = useWindowDimensions()
  return (
    <View
      accessible
      accessibilityRole="header"
      accessibilityLabel={`${title}. ${place ?? "No project"}, ${machine}. ${isWorking ? "Working " : ""}${state ?? ""}`}
      style={[styles.title, { maxWidth: width - 136 }]}
    >
      <Text look="threadTitle" numberOfLines={1} maxFontSizeMultiplier={1.3}>
        {title}
      </Text>
      <View style={styles.meta}>
        {place === null ? null : <RepoMark label={place} />}
        <Text
          look="meta"
          tone="mutedFg"
          numberOfLines={1}
          maxFontSizeMultiplier={1.3}
          style={styles.place}
        >
          {`${place ?? "No project"} · ${machine}`}
        </Text>
        {state === null ? null : (
          <View style={styles.state}>
            {isWorking ? <WorkRing size={12} tone="live" /> : null}
            <Text look="meta" tone={tone} maxFontSizeMultiplier={1.3}>
              {state}
            </Text>
          </View>
        )}
      </View>
    </View>
  )
})

export function menuOf(
  item: ThreadItem,
  now: number,
  {
    running,
    details,
    review,
    leave,
  }: {
    running: ReturnType<typeof runningTurnStart>
    details: () => void
    review: () => void
    /** The thread leaves the list, so the screen goes too. */
    leave: () => void
  },
): HeaderItems {
  const { machine, thread } = item
  const { summary } = thread
  const { isOff } = machine
  const pull = pullRequestPanel(summary.pullRequests ?? [], { running })
  const shown = pull.open ?? pull.merged[0] ?? null
  const repository = shown?.pr.repository ?? repositoryLabel(summary.place)
  const act = (go: (one: ThreadItem) => void) => () => {
    go(item)
    leave()
  }
  return [
    {
      type: "menu",
      label: "More",
      accessibilityLabel: "More",
      identifier: "thread-menu",
      icon: { type: "sfSymbol", name: "ellipsis" },
      menu: {
        items: [
          {
            type: "submenu",
            label: "",
            inline: true,
            items: [
              ...(shown === null || repository === null
                ? []
                : [
                    {
                      type: "action" as const,
                      label: `Pull Request #${shown.pr.number}`,
                      description: pullRequestRowWord(shown.state),
                      icon: {
                        type: "sfSymbol" as const,
                        name: "arrow.triangle.pull" as const,
                      },
                      onPress: () =>
                        openLink(
                          `https://github.com/${repository}/pull/${shown.pr.number}`,
                        ),
                    },
                  ]),
              {
                type: "action",
                label: "Review",
                disabled: isOff,
                icon: { type: "sfSymbol", name: "plus.forwardslash.minus" },
                onPress: review,
              },
              {
                type: "action",
                label: "Details",
                icon: { type: "sfSymbol", name: "info.circle" },
                onPress: details,
              },
            ],
          },
          {
            type: "submenu",
            label: "",
            inline: true,
            items: [
              isSettledRow(item)
                ? {
                    type: "action",
                    label: "Un-settle",
                    disabled: isOff,
                    icon: {
                      type: "sfSymbol",
                      name: "arrow.uturn.backward.circle",
                    },
                    onPress: () => unsettle(item),
                  }
                : {
                    type: "action",
                    label: "Settle",
                    disabled: isOff || inTurn(summary),
                    icon: { type: "sfSymbol", name: "checkmark.circle" },
                    onPress: act(settle),
                  },
              isSnoozed(thread, now)
                ? {
                    type: "action",
                    label: "Wake Now",
                    disabled: isOff,
                    icon: { type: "sfSymbol", name: "alarm" },
                    onPress: () => wake(item),
                  }
                : {
                    type: "submenu",
                    label: "Snooze Until",
                    icon: { type: "sfSymbol", name: "alarm" },
                    items: snoozeTimes(now).map(({ label, time, at }) => ({
                      type: "action" as const,
                      label,
                      description: time,
                      disabled: isOff,
                      onPress: act((one) => snooze(one, at)),
                    })),
                  },
            ],
          },
          {
            type: "submenu",
            label: "",
            inline: true,
            items: [
              {
                type: "action",
                label: "Rename",
                disabled: isOff,
                icon: { type: "sfSymbol", name: "pencil" },
                onPress: () => rename(item),
              },
              {
                type: "action",
                label: "Copy Link",
                icon: { type: "sfSymbol", name: "link" },
                onPress: () => copyLink(item),
              },
              {
                type: "action",
                label: "Archive",
                disabled: isOff,
                icon: { type: "sfSymbol", name: "archivebox" },
                onPress: act(archive),
              },
            ],
          },
          {
            type: "submenu",
            label: "",
            inline: true,
            items: [
              {
                type: "action",
                label: "Delete",
                destructive: true,
                disabled: isOff,
                icon: { type: "sfSymbol", name: "trash" },
                onPress: () => remove(item),
              },
            ],
          },
        ],
      },
    },
  ]
}

const styles = StyleSheet.create({
  title: { alignItems: "center" },
  meta: { flexDirection: "row", alignItems: "center", gap: 5, marginTop: 1 },
  place: { flexShrink: 1 },
  state: { flexDirection: "row", alignItems: "center", gap: 4 },
})
