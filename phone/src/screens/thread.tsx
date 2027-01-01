import {
  outboxRowOf,
  outgoingLanded,
  pendingLine,
  repositoryLabel,
  runningTurnStart,
  seenSeqOf,
  titleOf,
  type EarlierTurns,
  type ListThread,
  type OpenCard,
  type OutboxRow,
  type Outgoing,
  type SavedLog,
  type ThreadItem as TurnItem,
  type ThreadRow,
} from "@jrnxf/tiller/chat/client"
// One thread: its conversation, its open card and its composer.
import {
  KeyboardAwareLegendList,
  useKeyboardChatComposerInset,
  useKeyboardScrollToEnd,
} from "@legendapp/list/keyboard"
import {
  Stack,
  useIsFocused,
  useLocalSearchParams,
  useRouter,
} from "expo-router"
import {
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentRef,
} from "react"
import { AppState, StyleSheet, View } from "react-native"
import {
  KeyboardEvents,
  KeyboardGestureArea,
  KeyboardStickyView,
} from "react-native-keyboard-controller"
import { useSafeAreaInsets } from "react-native-safe-area-context"

import { useFrontThread } from "../alerts"
import { useSlowNow } from "../home/clock"
import { askMark } from "../home/guard"
import {
  copyText,
  homeMachine,
  type HomeMachine,
  type ThreadItem,
} from "../home/rows"
import { machines, threads } from "../machines"
import { pairingOf, readsOf } from "../machines/client"
import { machineKey, type OpenMachine } from "../machines/store"
import { useMachines } from "../machines/use-machines"
import { ApprovalCard } from "../thread/approval"
import { useCompose } from "../thread/compose"
import { Composer, type FieldRef } from "../thread/composer"
import {
  createAsking,
  createStill,
  ThreadPartsProvider,
  type ThreadParts,
} from "../thread/context"
import { details } from "../thread/details"
import { draftKey, drafts } from "../thread/drafts"
import { HeaderTitle, menuOf, stateWords } from "../thread/header"
import { useKeyboardRide } from "../thread/keyboard-ride"
import {
  EarlierRow,
  Latest,
  NoThread,
  OffLine,
  ThreadSkeleton,
  UnsentRow,
} from "../thread/parts"
import { QuestionCard } from "../thread/question"
import { TurnView } from "../thread/turn"
import { isOnItsWay, primedLogs, useThreadView } from "../thread/view"
import { wordsAfter } from "../thread/words-after"
import { BAR, color, space, usePlainColors } from "../ui/theme"
import { useTry } from "../ui/use-try"
import { FirstMessage, useWaitingThread, WaitingThread } from "./waiting-thread"

import type { LegendListRef } from "@legendapp/list/react-native"

/** The composer with one line of text, before it gives its own height. */
const COMPOSER = 84

type Row =
  | { kind: "earlier"; key: string; earlier: EarlierTurns }
  | {
      kind: "turn"
      key: string
      item: TurnItem
      isLast: boolean
      isEnd: boolean
    }
  | {
      kind: "unsent"
      key: string
      message: Outgoing
      row: OutboxRow | undefined
    }
  | { kind: "card"; key: string; card: OpenCard }

/** A new row is about one line tall when it comes. */
const NEW_ROW = 64

/**
 * The list guesses the height of a row that it did not measure from the rows
 * of its type. A guess that is too tall scrolls the screen to an empty place
 * for a frame, so the newest row has a type of its own and no tall guess.
 */
function rowType(row: Row): string {
  if (row.kind !== "turn") return row.kind
  return row.isLast ? row.key : row.kind
}

/** The machine and the list row of the thread, as Home shows them. */
function useListed(key: string, id: string) {
  const facts = useMachines()
  const lists = useSyncExternalStore(threads.subscribe, threads.snapshot)
  const now = useSlowNow(5000)
  const list = lists.find((one) => one.key === key)
  const fact = facts.find((one) => one.key === key)
  const machine = useMemo(
    () =>
      fact === undefined
        ? null
        : homeMachine(fact, list?.source, threads.readAt(key), now),
    [fact, list?.source, key, now],
  )
  const all = list?.threads.all
  return {
    machine,
    now,
    marks: list?.threads.marks,
    listed: all?.find(({ summary }) => summary.id === id) ?? null,
    summaries: useMemo(
      () =>
        new Map<string, ThreadRow>(
          (all ?? []).map(({ summary }) => [summary.id, summary]),
        ),
      [all],
    ),
  }
}

export function Thread() {
  const { machine: runner, id } = useLocalSearchParams<{
    machine: string
    id: string
  }>()
  const key = machineKey(runner)
  const listed = useListed(key, id)
  const open = useSyncExternalStore(machines.subscribe, () =>
    machines.open().find((one) => one.key === key),
  )
  const [tries, setTries] = useState(0)
  const { isTrying, start: startTry } = useTry()
  // A thread that waits on this phone keeps its screen until the thread is
  // ready to take its place.
  const unmade = useWaitingThread(key, id)
  const [isUnmade, setUnmade] = useState(false)
  const [made, setMade] = useState(() => primedLogs.messageOf(key, id))
  if (!isUnmade && unmade?.isStarted === false) setUnmade(true)
  const { top } = useSafeAreaInsets()
  if (listed.machine === null || open === undefined) {
    return (
      <View style={[styles.screen, { paddingTop: top + BAR }]}>
        <Stack.Screen options={{ headerShown: true, title: "" }} />
        <NoThread
          title="No connection to this machine"
          text={
            listed.machine?.offWords ?? "This phone is not paired to it now."
          }
          onRetry={null}
        />
      </View>
    )
  }
  if (isUnmade) {
    return (
      <WaitingThread
        one={unmade}
        machine={listed.machine}
        bar={top + BAR}
        onMade={(message) => {
          setMade(message)
          setUnmade(false)
        }}
      />
    )
  }
  return (
    <ReadThread
      key={`${pairingOf(open)}:${id}:${tries}`}
      id={id}
      open={open}
      machine={listed.machine}
      listed={listed.listed}
      summaries={listed.summaries}
      seenSeq={
        listed.listed === null || listed.marks === undefined
          ? 0
          : seenSeqOf(listed.listed.summary, listed.marks)
      }
      now={listed.now}
      made={made}
      isTrying={isTrying}
      onReload={() => {
        startTry()
        setTries((count) => count + 1)
      }}
    />
  )
}

type OpenThreadProps = {
  id: string
  open: OpenMachine
  machine: HomeMachine
  listed: ListThread | null
  summaries: ReadonlyMap<string, ThreadRow>
  seenSeq: number
  now: number
  /** The copy of the thread on this phone. */
  saved: SavedLog | null
  /** The message that just started it, which was on the screen before. */
  made: Outgoing["command"] | null
  /** The owner asked for the thread again a moment ago. */
  isTrying: boolean
  onReload: () => void
}

/** Reads the saved copy first, so the thread starts with it. */
function ReadThread(props: Omit<OpenThreadProps, "saved">) {
  const { id, open, made } = props
  const [saved, setSaved] = useState<SavedLog | null | undefined>(() =>
    primedLogs.of(open.key, id) === null ? undefined : null,
  )
  useEffect(() => {
    if (saved !== undefined) return
    let isHere = true
    const show = (log: SavedLog | null) => {
      if (isHere) setSaved(log)
    }
    open.saved.read(id).then(show, () => show(null))
    return () => {
      isHere = false
    }
  }, [saved, open, id])
  const { top } = useSafeAreaInsets()
  if (saved !== undefined) return <OpenThread {...props} saved={saved} />
  return (
    <View style={[styles.screen, { paddingTop: top + BAR }]}>
      <Stack.Screen options={{ headerShown: true, title: "" }} />
      {made === null ? <ThreadSkeleton /> : <FirstMessage command={made} />}
    </View>
  )
}

function OpenThread({
  id,
  open,
  machine,
  listed,
  summaries,
  seenSeq,
  now,
  saved,
  made,
  isTrying,
  onReload,
}: OpenThreadProps) {
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const bottom = Math.max(insets.bottom, 12)
  const key = draftKey(open.key, id)
  const summary = listed?.summary ?? null
  const children = useMemo(
    () =>
      new Set(
        [...summaries.values()]
          .filter(({ parent }) => parent === id)
          .map((one) => one.id),
      ),
    [summaries, id],
  )
  const view = useThreadView(open, id, summary, children, saved, machine.isOff)
  const { log, items, card, connection, earlier, status, title, isReady } = view
  const { sending, inStepAt } = view
  const isOff = machine.isOff
  const since = summary?.stateSince ?? log.entries.at(-1)?.seq ?? 0

  // --- The parts of the turns -------------------------------------------------

  const field = useRef<FieldRef>(null)
  const reads = readsOf(open)
  const [kept] = useState(() => ({
    opened: new Map<string, unknown>(),
    still: createStill(),
    asking: createAsking(),
  }))
  const { still, asking } = kept
  const parts = useMemo(
    (): ThreadParts => ({
      ...kept,
      machine,
      thread: id,
      since,
      reads,
      summaries,
      openThread: (thread) =>
        router.push({
          pathname: "/thread/[machine]/[id]",
          params: { machine: machine.runner, id: thread },
        }),
      edit: (message) => {
        drafts.write(key, { text: wordsAfter(message, drafts.read(key).text) })
        field.current?.focus()
      },
    }),
    [kept, machine, id, since, reads, summaries, router, key],
  )

  // --- The list ---------------------------------------------------------------

  const list = useRef<LegendListRef>(null)
  const dock = useRef<ComponentRef<typeof View>>(null)
  const [first] = useState(COMPOSER + bottom)
  const { contentInsetEndAdjustment, onComposerLayout } =
    useKeyboardChatComposerInset(list, dock, first)
  const { freeze, scrollMessageToEnd } = useKeyboardScrollToEnd({
    listRef: list,
  })
  const [isAtEnd, setAtEnd] = useState(true)
  // A thread that the app just started has one turn, so nothing scrolls first.
  const [isPlaced, setPlaced] = useState(
    () => made === null && primedLogs.of(open.key, id) !== null,
  )

  const asks = askMark(card)
  const waiting = useSyncExternalStore(
    open.outbox.subscribe,
    open.outbox.snapshot,
  )
  const rows = useMemo((): Row[] => {
    const last = items.at(-1)
    const under: Row[] = [
      ...sending
        .filter(
          (one) =>
            !outgoingLanded(one, log.entries, log.state) &&
            (!isOnItsWay(one) || one.place === undefined),
        )
        .map((message) => ({
          kind: "unsent" as const,
          key: `unsent:${message.command.draft.id}`,
          message,
          row: outboxRowOf(waiting.rows, message),
        })),
      ...(card === null
        ? []
        : [{ kind: "card" as const, key: `card:${card.id}`, card }]),
    ]
    return [
      ...(earlier === null
        ? []
        : [{ kind: "earlier" as const, key: "earlier", earlier }]),
      ...items.map(({ key: itemKey, item }) => ({
        kind: "turn" as const,
        key: itemKey,
        item,
        isLast: item === last?.item,
        isEnd: item === last?.item && under.length === 0,
      })),
      ...under,
    ]
  }, [items, earlier, sending, waiting, log.entries, log.state, card])

  const { showEnd, isRiding, follow } = useKeyboardRide(list, rows, isAtEnd)

  // A card under the finger moves with the text above it and the keyboard.
  useEffect(() => still.moved(asks), [still, asks])
  useEffect(() => {
    const events = (["keyboardWillShow", "keyboardWillHide"] as const).map(
      (name) => KeyboardEvents.addListener(name, () => still.moved()),
    )
    return () => {
      for (const event of events) event.remove()
    }
  }, [still])

  // --- What the owner saw -------------------------------------------------------

  const isFront = useIsFocused()
  useFrontThread(machine.runner, id, isFront)
  const lastSeq = summary?.seq ?? null
  const saw = useEffectEvent(() => {
    if (AppState.currentState !== "active") return
    void threads
      .of(open.key)
      ?.markSeen(id)
      .catch(() => undefined)
  })
  /** The last change that is on the screen. */
  const seen = isAtEnd && isFront && isPlaced ? lastSeq : null
  useEffect(() => {
    if (seen === null) return
    saw()
    // News that came in the background counts when the owner is back.
    const listener = AppState.addEventListener("change", () => saw())
    return () => listener.remove()
  }, [seen])

  // --- The bar ------------------------------------------------------------------

  const running = useMemo(() => runningTurnStart(log.entries), [log.entries])
  const { text: state, tone, isWorking } = stateWords(status, card, isOff)
  const place = summary === null ? null : repositoryLabel(summary.place)
  const name = title === "" && summary !== null ? titleOf(summary) : title
  const item = useMemo(
    (): ThreadItem | null =>
      listed === null
        ? null
        : {
            kind: "row",
            key: `${machine.key}:${id}`,
            section: "active",
            machine,
            thread: listed,
            openCard: card,
            seenSeq,
            isLast: true,
          },
    [listed, machine, id, card, seenSeq],
  )
  const facts = useMemo(
    () => ({ machine: machine.name, summary, log }),
    [machine.name, summary, log],
  )
  useEffect(() => {
    if (isFront) details.give(facts)
  })
  const isKnown = isReady || summary !== null
  const slowMinute = Math.floor(now / 60_000) * 60_000
  const options = useMemo(
    () => ({
      headerShown: true,
      title: "",
      // oxlint-disable-next-line react/no-unstable-nested-components -- the header calls it as a function, and it is no component
      headerTitle: () => (
        <HeaderTitle
          title={name}
          place={place}
          machine={machine.name}
          state={isKnown ? state : null}
          tone={tone}
          isWorking={isWorking}
        />
      ),
      unstable_headerRightItems: () =>
        item === null
          ? []
          : menuOf(item, slowMinute, {
              running,
              details: () =>
                router.push({
                  pathname: "/details/[machine]/[id]",
                  params: { machine: machine.runner, id },
                }),
              review: () =>
                router.push({
                  pathname: "/page/[machine]/[page]",
                  params: { machine: machine.runner, page: "review", id },
                }),
              leave: () => router.back(),
            }),
    }),
    [
      name,
      place,
      machine.name,
      machine.runner,
      id,
      isKnown,
      state,
      tone,
      isWorking,
      item,
      slowMinute,
      running,
      router,
    ],
  )
  // The owner deleted it: the list has no such thread now.
  const wasListed = useRef(listed !== null)
  useEffect(() => {
    if (listed !== null) wasListed.current = true
    else if (wasListed.current && isFront && connection === "not_found") {
      router.back()
    }
  }, [listed, isFront, connection, router])

  // --- The composer -------------------------------------------------------------

  const compose = useCompose({
    machine: open,
    name: machine.name,
    thread: id,
    view,
    isOff,
    asking: card?.kind === "question" ? asking.say : null,
    onSend: showEnd,
  })
  const lastTurn = view.turns.at(-1) ?? null
  const { retry, takeBack } = compose

  const renderItem = ({ item: row }: { item: Row }) => {
    switch (row.kind) {
      case "earlier":
        return <EarlierRow earlier={row.earlier} />
      case "turn":
        return (
          <View style={styles.turn}>
            <TurnView item={row.item} isLast={row.isLast} isEnd={row.isEnd} />
          </View>
        )
      case "unsent":
        return (
          <View style={styles.turn}>
            <UnsentRow
              message={row.message}
              row={row.row}
              machine={machine.name}
              onRetry={() => retry(row.message)}
              onRemove={() => void takeBack(row.message)}
            />
          </View>
        )
      case "card":
        return (
          <View style={styles.card}>
            {row.card.kind === "approval" ? (
              <ApprovalCard key={row.card.id} card={row.card} turn={lastTurn} />
            ) : (
              <QuestionCard key={row.card.id} card={row.card} since={since} />
            )}
          </View>
        )
    }
  }

  const bar = insets.top + BAR
  const fade = usePlainColors()
  const pending = pendingLine(summary?.pending)
  const isGone = connection === "not_found"
  const isFailed = connection === "closed" && !isReady
  const isShown = isReady && !isGone
  return (
    <ThreadPartsProvider value={parts}>
      <Stack.Screen options={options} />
      <View style={styles.screen}>
        {isShown ? (
          <KeyboardGestureArea
            interpolator="ios"
            offset={COMPOSER + 8}
            style={[styles.area, { marginTop: bar }]}
          >
            <KeyboardAwareLegendList
              ref={list}
              testID="thread"
              data={rows}
              renderItem={renderItem}
              keyExtractor={(row) => row.key}
              getItemType={rowType}
              estimatedItemSize={isPlaced ? NEW_ROW : 320}
              drawDistance={600}
              // The parts of a turn keep state of their own.
              recycleItems={false}
              alignItemsAtEnd={false}
              initialScrollAtEnd
              {...follow}
              maintainVisibleContentPosition={{ data: true, size: true }}
              contentInsetEndAdjustment={contentInsetEndAdjustment}
              keyboardOffset={bottom - 8}
              keyboardLiftBehavior="whenAtEnd"
              freeze={freeze}
              keyboardDismissMode="interactive"
              keyboardShouldPersistTaps="handled"
              contentInsetAdjustmentBehavior="never"
              automaticallyAdjustsScrollIndicatorInsets={false}
              onLoad={() => requestAnimationFrame(() => setPlaced(true))}
              onEndVisible={setAtEnd}
              onContentSizeChange={() => still.moved()}
              onStartReached={() => {
                if (earlier !== null && !earlier.failed) earlier.load()
              }}
              onStartReachedThreshold={1}
              contentContainerStyle={styles.list}
              style={styles.area}
            />
          </KeyboardGestureArea>
        ) : null}
        {isGone ? (
          <NoThread
            title="This thread is gone"
            text={`${machine.name} does not have it now.`}
            onRetry={null}
          />
        ) : (isFailed || (isOff && !isReady)) && !isTrying ? (
          <NoThread
            title="The thread did not load"
            text={isOff ? machine.offWords : null}
            onRetry={onReload}
          />
        ) : !isShown || !isPlaced ? (
          <View
            pointerEvents="none"
            style={[styles.over, { top: bar, backgroundColor: color.bg }]}
          >
            {made === null ? (
              <ThreadSkeleton />
            ) : (
              <FirstMessage command={made} />
            )}
          </View>
        ) : null}
        <View style={[styles.bar, { height: bar }]} />
        {isShown ? (
          <KeyboardStickyView
            offset={{ closed: 0, opened: bottom - 8 }}
            style={styles.dock}
            pointerEvents="box-none"
          >
            {isAtEnd || isRiding || !isPlaced ? null : (
              <Latest
                onPress={() =>
                  void scrollMessageToEnd({
                    animated: true,
                    closeKeyboard: false,
                  })
                }
              />
            )}
            <View
              ref={dock}
              onLayout={(event) => {
                onComposerLayout(event)
                still.moved()
              }}
              style={{
                experimental_backgroundImage: `linear-gradient(to top, ${fade.bg} 72%, ${fade.bg}00)`,
              }}
            >
              {isOff ? (
                <OffLine
                  text={`${machine.isAway ? `No connection to ${machine.name}.` : machine.offWords}${copyText(inStepAt, "the", now)}`}
                />
              ) : null}
              {pending === null ? null : <OffLine text={pending} />}
              <Composer
                compose={compose}
                reads={reads}
                provider={view.provider}
                field={field}
                placeholder={
                  card?.kind === "question"
                    ? "Or type your own answer"
                    : card?.kind === "approval" && card.plan !== undefined
                      ? "Or say what to change"
                      : "Message"
                }
                bottom={bottom}
              />
            </View>
          </KeyboardStickyView>
        ) : null}
      </View>
    </ThreadPartsProvider>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.bg },
  area: { flex: 1 },
  bar: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    borderBottomWidth: 1,
    borderColor: color.border,
    backgroundColor: color.bg,
  },
  over: { position: "absolute", left: 0, right: 0, bottom: 0 },
  dock: { position: "absolute", left: 0, right: 0, bottom: 0 },
  list: { paddingTop: 24 },
  turn: { paddingHorizontal: space.column, paddingBottom: 20 },
  // The space over a card is 12, and a turn leaves 20.
  card: { paddingHorizontal: space.screen, marginTop: -8, paddingBottom: 16 },
})
