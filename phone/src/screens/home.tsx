// Home: the threads of each machine in one list that follows them live.
import { AnimatedLegendList } from "@legendapp/list/reanimated"
import { Stack, useRouter } from "expo-router"
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import { StyleSheet, View } from "react-native"
import { LinearTransition, useReducedMotion } from "react-native-reanimated"
import { useSafeAreaInsets } from "react-native-safe-area-context"

import { ThreadCard } from "../home/card"
import { useSlowNow } from "../home/clock"
import { homeMenu } from "../home/menu"
import { Arrive, Banner, Label, Leaving, More, None } from "../home/parts"
import { ThreadRow } from "../home/row"
import {
  homeItems,
  homeMachine,
  isSameItem,
  SETTLED_FIRST,
  SETTLED_STEP,
  type ThreadItem,
  type WaitingItem,
} from "../home/rows"
import { HomeSkeleton } from "../home/skeleton"
import {
  StageContext,
  useStageOf,
  type ShownItem,
  type Stage,
} from "../home/stage"
import { useUsageLine } from "../home/usage"
import { WaitingRow } from "../home/waiting-row"
import { threads, waiting } from "../machines"
import { useMachines, useMachineViews } from "../machines/use-machines"
import { endSplash } from "../splash"
import { color, motion, usePlainColors } from "../ui/theme"

import type { LegendListRef, ViewToken } from "@legendapp/list/react-native"
import type { GestureResponderEvent, NativeScrollEvent } from "react-native"

import type { MachineView } from "../machines/use-machines"
import type { PageName } from "../page/pages"

const { duration, dampingRatio } = motion.listMove.spring
const move = LinearTransition.springify(duration).dampingRatio(dampingRatio)

const viewability = {
  itemVisiblePercentThreshold: 30,
  minimumViewTime: 150,
}

const kindOf = (item: ShownItem) =>
  item.kind === "leaving" ? item.item.kind : item.kind

const isSame = (a: ShownItem, b: ShownItem) =>
  a.kind === "leaving" || b.kind === "leaving" ? a === b : isSameItem(a, b)

/** The rows in view, for the streams that give the open cards. */
function look({ viewableItems }: { viewableItems: ViewToken<ShownItem>[] }) {
  const rows = new Map<string, string[]>()
  for (const { item } of viewableItems) {
    if (item.kind !== "card" && item.kind !== "row") continue
    const ids = rows.get(item.machine.key) ?? []
    ids.push(item.thread.summary.id)
    rows.set(item.machine.key, ids)
  }
  threads.look(rows)
}

function useHomeItems(query: string, settledShown: number) {
  const facts = useMachines()
  const lists = useSyncExternalStore(threads.subscribe, threads.snapshot)
  const unmade = useSyncExternalStore(waiting.subscribe, waiting.snapshot)
  const now = useSlowNow(5000)
  return useMemo(() => {
    const machines = facts.map((machine) =>
      homeMachine(
        machine,
        lists.find(({ key }) => key === machine.key)?.source,
        threads.readAt(machine.key),
        now,
      ),
    )
    return homeItems({
      machines,
      lists,
      waiting: unmade,
      now,
      query,
      settledShown,
    })
  }, [facts, lists, unmade, now, query, settledShown])
}

// The event of a scroll has no system insets. These are the heights of the
// bar and of the search field, which the system draws over the list. The bar
// leaves while the field has the search.
const TITLE = 54
const SEARCH = 53
/** Some frames, so the list has placed its rows. */
const PLACED_MS = 80

/**
 * When rows leave, or a thread below goes to the top, the list keeps the first
 * row in its place and can stay past its own end. This takes it back.
 */
function useEnd(isWaiting: boolean, isSearch: boolean) {
  const { top: safeTop, bottom } = useSafeAreaInsets()
  const top = isSearch ? safeTop : safeTop + TITLE
  const list = useRef<LegendListRef>(null)
  const last = useRef<NativeScrollEvent>(null)
  // Without it, a change of the rows takes the last ones under the field.
  useLayoutEffect(() => {
    if (isWaiting) return
    list.current?.reportContentInset({
      top,
      bottom: bottom + SEARCH,
    })
  }, [bottom, isWaiting, top])
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  const check = useCallback(() => {
    const event = last.current
    if (event === null) return
    const { contentOffset, layoutMeasurement } = event
    // The length holds the inset of the end that the list knows.
    const length = list.current?.getState().contentLength ?? 0
    const end = Math.max(-top, length - layoutMeasurement.height)
    if (contentOffset.y <= end + 8) return
    void list.current?.scrollToOffset({ offset: end, animated: true })
  }, [top])
  const scrolled = useCallback((event: NativeScrollEvent) => {
    last.current = event
  }, [])
  /** The rows changed. */
  const moved = useCallback(() => {
    clearTimeout(timer.current)
    timer.current = setTimeout(check, PLACED_MS)
  }, [check])
  return { list, moved, scrolled }
}

/** A list that scrolls gives an event in each frame. */
const REST_MS = 150
/** A smaller move is the list that keeps its place, not a scroll. */
const SCROLL_FROM = 80

/**
 * True while the list scrolls. A list with a layout animation gives no view of
 * a row that left the screen to another row, so 500 rows would be 500 views.
 */
function useScrolls() {
  const [isScrolling, setScrolling] = useState(false)
  const restedAt = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const scrolls = useCallback((y: number) => {
    if (Math.abs(y - restedAt.current) > SCROLL_FROM) setScrolling(true)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      restedAt.current = y
      setScrolling(false)
    }, REST_MS)
  }, [])
  return { isScrolling, scrolls }
}

type Touch = GestureResponderEvent["nativeEvent"]

/** The list stands still until the last finger leaves it. */
function useFingers(stage: Stage) {
  const fingers = useRef<Touch["identifier"][]>([])
  return useMemo(() => {
    const idsOf = (touches: readonly Touch[]) =>
      touches.map(({ identifier }) => identifier)
    const onTouchStart = ({ nativeEvent }: GestureResponderEvent) => {
      // A finger whose end did not come here is no finger on the glass.
      const down = idsOf(nativeEvent.touches)
      fingers.current = [
        ...fingers.current.filter((id) => down.includes(id)),
        ...idsOf(nativeEvent.changedTouches),
      ]
      stage.hold("touch")
    }
    const onTouchEnd = ({ nativeEvent }: GestureResponderEvent) => {
      const down = idsOf(nativeEvent.touches)
      fingers.current = fingers.current.filter((id) => down.includes(id))
      if (fingers.current.length === 0) stage.release("touch")
    }
    return { onTouchStart, onTouchEnd, onTouchCancel: onTouchEnd }
  }, [stage])
}

export function Home() {
  const router = useRouter()
  const still = useReducedMotion()
  const [query, setQuery] = useState("")
  const [isSearch, setSearch] = useState(false)
  const [settledShown, setSettledShown] = useState(SETTLED_FIRST)
  const [isDown, setDown] = useState(false)
  const latest = useHomeItems(query, settledShown)
  const { items, stage } = useStageOf(latest, query.trim())
  const fingers = useFingers(stage)
  const { top } = useSafeAreaInsets()
  const isWaiting = items.some(({ kind }) => kind === "skeleton")
  const [isPlaced, setPlaced] = useState(false)
  // The splash goes when the rows are on the screen, or for the skeleton.
  useEffect(() => {
    if (isWaiting || isPlaced) endSplash()
  }, [isWaiting, isPlaced])
  const { list, moved, scrolled } = useEnd(isWaiting, isSearch)
  const { isScrolling, scrolls } = useScrolls()
  const shown = useRef(items)
  useEffect(() => {
    if (shown.current === items) return
    shown.current = items
    moved()
  }, [items, moved])
  const views = useMachineViews()
  const usage = useUsageLine(views.filter(({ state }) => state === "connected"))

  const openThread = useCallback(
    ({ machine, thread }: ThreadItem) =>
      router.push({
        pathname: "/thread/[machine]/[id]",
        params: { machine: machine.runner, id: thread.summary.id },
      }),
    [router],
  )
  const openWaiting = useCallback(
    ({ machine, thread }: WaitingItem) =>
      router.push({
        pathname: "/thread/[machine]/[id]",
        params: { machine: machine.runner, id: thread },
      }),
    [router],
  )
  const openNew = useCallback(() => router.push("/new-thread"), [router])
  const openMachines = useCallback(() => router.push("/machines"), [router])
  const openPage = (machine: MachineView, page: PageName) =>
    router.push({
      pathname: "/page/[machine]/[page]",
      params: { machine: machine.runner, page },
    })

  const renderItem = useCallback(
    ({ item }: { item: ShownItem }) => {
      switch (item.kind) {
        case "leaving":
          return (
            <Leaving key={`leaving:${item.key}`}>
              {item.item.kind === "card" ? (
                <ThreadCard item={item.item} onOpen={openThread} />
              ) : (
                <ThreadRow item={item.item} onOpen={openThread} />
              )}
            </Leaving>
          )
        case "card":
          return (
            <Arrive itemKey={item.key}>
              <ThreadCard key={item.key} item={item} onOpen={openThread} />
            </Arrive>
          )
        case "row":
          return (
            <Arrive itemKey={item.key}>
              <ThreadRow item={item} onOpen={openThread} />
            </Arrive>
          )
        case "waiting":
          return (
            <Arrive itemKey={item.key}>
              <WaitingRow item={item} onOpen={openWaiting} />
            </Arrive>
          )
        case "label":
          return <Label item={item} />
        case "banner":
          return <Banner item={item} onPress={openMachines} />
        case "more":
          return (
            <More
              item={item}
              onPress={() => setSettledShown((count) => count + SETTLED_STEP)}
            />
          )
        case "none":
          return <None item={item} onStart={openNew} />
        case "skeleton":
          return null
      }
    },
    [openMachines, openNew, openThread, openWaiting],
  )

  return (
    <StageContext value={stage}>
      <Stack.Screen
        options={{
          headerShown: true,
          title: "Threads",
          // The rows under the bar must not run through its title. Only here:
          // a page that is not a long list gets a tinted bar at rest from it.
          scrollEdgeEffects: {
            top: "hard",
            bottom: "automatic",
            left: "automatic",
            right: "automatic",
          },
          headerSearchBarOptions: {
            placeholder: "Search",
            hideWhenScrolling: false,
            onChangeText: ({ nativeEvent }) => setQuery(nativeEvent.text),
            onFocus: () => setSearch(true),
            onCancelButtonPress: () => {
              setSearch(false)
              setQuery("")
            },
          },
          unstable_headerRightItems: () =>
            homeMenu({ machines: views, usage, openMachines, openPage }),
        }}
      />
      <AnimatedLegendList
        // A list that starts with its rows places each one before it shows.
        key={isWaiting ? "skeleton" : "threads"}
        ref={list}
        // The list shows its rows in the frame after this event.
        onLoad={() => requestAnimationFrame(() => setPlaced(!isWaiting))}
        data={items}
        renderItem={renderItem}
        keyExtractor={({ key }) => key}
        getItemType={kindOf}
        estimatedItemSize={64}
        itemsAreEqual={isSame}
        recycleItems
        drawDistance={700}
        maintainVisibleContentPosition={{ data: isDown, size: true }}
        itemLayoutAnimation={still || isScrolling ? undefined : move}
        onItemSizeChanged={({ itemKey }) => stage.guard.resized(itemKey)}
        viewabilityConfig={viewability}
        onViewableItemsChanged={look}
        {...fingers}
        onScrollBeginDrag={() => {
          stage.hold("drag")
          stage.closeSwiped()
        }}
        onScrollEndDrag={() => stage.release("drag")}
        onScroll={({ nativeEvent }) => {
          scrolled(nativeEvent)
          scrolls(nativeEvent.contentOffset.y)
          setDown(nativeEvent.contentOffset.y + top + TITLE > 40)
        }}
        contentInsetAdjustmentBehavior="automatic"
        // The clamp of scrollTo does not know the inset of the system.
        scrollToOverflowEnabled
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.list}
        style={styles.screen}
        testID="threads"
      />
      {isWaiting || !isPlaced ? (
        <View
          style={[styles.skeleton, { top: top + TITLE }]}
          pointerEvents="none"
        >
          <HomeSkeleton />
        </View>
      ) : null}
      <BottomBar onNew={openNew} />
    </StageContext>
  )
}

/**
 * iOS picks the color of the icon from the tint, and only when the tint is
 * set. So the tint is a color of one appearance: a change sets it again.
 */
function BottomBar({ onNew }: { onNew: () => void }) {
  const { primary } = usePlainColors()
  return (
    <Stack.Toolbar>
      <Stack.Toolbar.SearchBarSlot />
      <Stack.Toolbar.Spacer />
      <Stack.Toolbar.Button
        accessibilityLabel="New thread"
        icon="square.and.pencil"
        variant="prominent"
        tintColor={primary}
        onPress={onNew}
      />
    </Stack.Toolbar>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  list: { paddingBottom: 24 },
  skeleton: { ...StyleSheet.absoluteFill, backgroundColor: color.bg },
})
