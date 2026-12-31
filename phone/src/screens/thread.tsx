import { titleOf } from "@jrnxf/tiller/chat/client"
import { Stack, useLocalSearchParams } from "expo-router"
import { useSyncExternalStore } from "react"

import { threads } from "../machines"
import { machineKey } from "../machines/store"

/** The thread itself comes with the next task. Now only its title is here. */
export function Thread() {
  const { machine, id } = useLocalSearchParams<{
    machine: string
    id: string
  }>()
  const lists = useSyncExternalStore(threads.subscribe, threads.snapshot)
  const thread = lists
    .find(({ key }) => key === machineKey(machine))
    ?.threads.all.find(({ summary }) => summary.id === id)
  return (
    <Stack.Screen
      options={{
        headerShown: true,
        title: thread === undefined ? "" : titleOf(thread.summary),
      }}
    />
  )
}
