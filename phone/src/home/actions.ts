import {
  snoozeTimes,
  SourceError,
  titleOf,
  type ThreadList,
} from "@jrnxf/tiller/chat/client"
// What the owner does to a thread from its row: settle, snooze and the menu.
import { plainTitle } from "@jrnxf/tiller/chat/protocol"
import { setStringAsync } from "expo-clipboard"
import { ActionSheetIOS, Alert } from "react-native"

import { threads } from "../machines"
import { haptic } from "../ui/haptics"

import type { ThreadItem } from "./rows"

/** Sends one command, and says when the machine did not take it. */
function run(
  { machine }: ThreadItem,
  failed: string,
  act: (list: ThreadList) => Promise<void>,
): void {
  const list = threads.of(machine.key)
  if (list === null) return
  act(list).catch((error: unknown) => {
    haptic("failed")
    Alert.alert(
      failed,
      error instanceof SourceError && error.status < 500
        ? error.message
        : `No connection to ${machine.name}.`,
    )
  })
}

export const settle = (item: ThreadItem) =>
  run(item, "Not settled", (list) => list.settle(item.thread.summary.id))

export const unsettle = (item: ThreadItem) =>
  run(item, "Still settled", (list) => list.unsettle(item.thread.summary.id))

export const snooze = (item: ThreadItem, until: number) =>
  run(item, "Not snoozed", (list) => list.snooze(item.thread.summary.id, until))

export const wake = (item: ThreadItem) =>
  run(item, "Still snoozed", (list) => list.wake(item.thread.summary.id))

export const archive = (item: ThreadItem) =>
  run(item, "Not archived", (list) =>
    list.archive(item.thread.summary.id, true),
  )

/** `onEnd`: the sheet is gone, with a time or with none. */
export function pickSnooze(
  item: ThreadItem,
  onEnd: (hasTime: boolean) => void,
): void {
  const times = snoozeTimes(Date.now())
  ActionSheetIOS.showActionSheetWithOptions(
    {
      title: "Snooze until",
      options: [
        ...times.map(({ label, time }) => `${label} (${time})`),
        "Cancel",
      ],
      cancelButtonIndex: times.length,
    },
    (index) => {
      const time = times[index]
      onEnd(time !== undefined)
      if (time !== undefined) snooze(item, time.at)
    },
  )
}

export function rename(item: ThreadItem): void {
  const { summary } = item.thread
  Alert.prompt(
    "Rename",
    undefined,
    [
      { text: "Cancel", style: "cancel" },
      {
        text: "Rename",
        isPreferred: true,
        onPress: (value?: string) => {
          const title = value?.trim() ?? ""
          if (title === "" || title === summary.title) return
          run(item, "Not renamed", (list) => list.rename(summary.id, title))
        },
      },
    ],
    "plain-text",
    plainTitle(summary.title) ?? "",
  )
}

export function remove(item: ThreadItem): void {
  const { summary } = item.thread
  Alert.alert(
    `Delete “${titleOf(summary)}”?`,
    `${item.machine.name} deletes the thread with all its messages. You cannot get it back.`,
    [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () =>
          run(item, "Not deleted", (list) => list.remove(summary.id)),
      },
    ],
  )
}

export function copyLink({ machine, thread }: ThreadItem): void {
  void setStringAsync(
    `${machine.url}/threads/${encodeURIComponent(thread.summary.id)}`,
  ).then(() => haptic("done"))
}
