// A new thread that its machine did not make yet: its message, and what it
// waits for. It has the place of the thread that follows, so nothing moves
// when the machine makes it.
import { heldMessageOf, repositoryLabel } from "@jrnxf/tiller/chat/client"
import { Stack, useRouter } from "expo-router"
import {
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import { ScrollView, StyleSheet, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"

import { firstLineOf, type HomeMachine } from "../home/rows"
import { waiting } from "../machines"
import { readyStarted } from "../new-thread/started"
import { WORDS } from "../new-thread/store"
import { drafts } from "../thread/drafts"
import { HeaderTitle } from "../thread/header"
import { OffLine, UnsentRow } from "../thread/parts"
import { wordsAfter } from "../thread/words-after"
import { haptic } from "../ui/haptics"
import { color, space } from "../ui/theme"

import type { Outgoing } from "@jrnxf/tiller/chat/client"

import type { WaitingThread as Waiting } from "../machines/waiting"

/** The message at its place in the thread, while the list is not there yet. */
export function FirstMessage({ command }: { command: Outgoing["command"] }) {
  return (
    <View style={styles.list}>
      <UnsentRow
        message={{ command, state: "accepted", reason: null }}
        row={undefined}
        machine=""
        onRetry={() => undefined}
        onRemove={() => undefined}
      />
    </View>
  )
}

export const useWaitingThread = (key: string, id: string) =>
  useSyncExternalStore(waiting.subscribe, waiting.snapshot).find(
    ({ machine, command }) => machine.key === key && command.thread === id,
  )

export function WaitingThread({
  one,
  machine,
  bar,
  onMade,
}: {
  /** Undefined after it left this phone. */
  one: Waiting | undefined
  machine: HomeMachine
  /** The height of the bar. */
  bar: number
  /** The thread can open now. Its list shows this message until it is there. */
  onMade: (message: Outgoing["command"]) => void
}) {
  const router = useRouter()
  const insets = useSafeAreaInsets()
  // The screen keeps its words while it goes away.
  const [last, setLast] = useState(one)
  if (one !== undefined && one !== last) setLast(one)
  const shown = one ?? last
  const [error, setError] = useState<string | null>(null)
  const isLeaving = useRef(false)

  const isMade = one?.isStarted === true
  const made = useEffectEvent(async (isHere: () => boolean) => {
    if (one === undefined) return
    haptic("done")
    await readyStarted(one.machine, one.command, isHere)
    const message = heldMessageOf(one.command)
    if (isHere() && message !== null) onMade(message)
  })
  useEffect(() => {
    if (!isMade) return
    let isHere = true
    void made(() => isHere)
    return () => {
      isHere = false
    }
  }, [isMade])
  // Its machine cleared this phone, or it left in another way.
  const isGone = one === undefined
  useEffect(() => {
    if (isGone && !isLeaving.current && router.canGoBack()) router.back()
  }, [isGone, router])

  const title =
    shown === undefined ? "" : firstLineOf(shown.command.message.text)
  const place =
    shown === undefined ? null : repositoryLabel(shown.command.place)
  const isRefused = shown?.row.state === "refused"
  const state = machine.isOff
    ? "Offline"
    : isRefused
      ? "Did not start"
      : isMade
        ? "Starting"
        : "Not started"
  const tone = isRefused && !machine.isOff ? "fail" : "mutedFg"
  const options = useMemo(
    () => ({
      headerShown: true,
      title: "",
      // oxlint-disable-next-line react/no-unstable-nested-components -- the header calls it as a function, and it is no component
      headerTitle: () => (
        <HeaderTitle
          title={title}
          place={place}
          machine={machine.name}
          state={state}
          tone={tone}
          isWorking={false}
        />
      ),
    }),
    [title, place, machine.name, state, tone],
  )

  const message = shown === undefined ? null : heldMessageOf(shown.command)
  if (shown === undefined || message === null) return null
  const { outbox } = shown.machine

  const fail = (failure: unknown) => {
    haptic("failed")
    setError(
      failure instanceof Error
        ? failure.message
        : "It did not work. Try again.",
    )
  }
  /** The words go back to the new thread, with the choices of its machine. */
  async function takeBack() {
    if (shown === undefined || isLeaving.current) return
    isLeaving.current = true
    try {
      const { id } = shown.row
      const isBack = await (isRefused ? outbox.remove(id) : outbox.takeBack(id))
      if (!isBack) {
        isLeaving.current = false
        return
      }
    } catch (failure) {
      isLeaving.current = false
      return fail(failure)
    }
    drafts.write(WORDS, {
      text: wordsAfter(shown.command.message.text, drafts.read(WORDS).text),
    })
    if (router.canGoBack()) router.back()
    router.push("/new-thread")
  }
  function retry() {
    if (shown === undefined) return
    setError(null)
    outbox.retry(shown.row.id).then(({ state: now }) => {
      if (now === "refused") haptic("failed")
    }, fail)
  }

  return (
    <View style={styles.screen}>
      <Stack.Screen options={options} />
      <ScrollView
        testID="waiting-thread"
        style={[styles.area, { marginTop: bar }]}
        contentContainerStyle={styles.list}
        contentInsetAdjustmentBehavior="never"
      >
        <UnsentRow
          message={{
            command: message,
            state: isRefused ? "refused" : isMade ? "accepted" : "held",
            reason: shown.row.reason?.message ?? null,
          }}
          row={shown.row}
          machine={machine.name}
          onRetry={retry}
          onRemove={() => void takeBack()}
        />
      </ScrollView>
      <View style={{ paddingBottom: Math.max(insets.bottom, 12) }}>
        {error === null ? null : <OffLine text={error} />}
        {machine.isOff ? (
          <OffLine
            text={
              machine.isAway
                ? `No connection to ${machine.name}.`
                : machine.offWords
            }
          />
        ) : null}
      </View>
      <View style={[styles.bar, { height: bar }]} />
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.bg },
  area: { flex: 1 },
  list: {
    paddingTop: 24,
    paddingBottom: 16,
    paddingHorizontal: space.column,
  },
  bar: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    borderBottomWidth: 1,
    borderColor: color.border,
    backgroundColor: color.bg,
  },
})
