// A web page of a machine, signed in: its automations, its board, its usage,
// or the review of a thread. Swift draws it (modules/tiller-page) and keeps the
// credential. This screen gives the bar and the way out.
import { PHONE_APP_AGENT } from "@shared/page/phone-app"
import {
  Stack,
  useIsFocused,
  useLocalSearchParams,
  useRouter,
} from "expo-router"
import { Monitor } from "lucide-react-native"
import { useMemo, useRef, useState, useSyncExternalStore } from "react"
import { StyleSheet, useWindowDimensions, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"

import { PageView, type PageRef } from "../../modules/tiller-page"
import { useSlowNow } from "../home/clock"
import { homeMachine } from "../home/rows"
import { machines, threads } from "../machines"
import { pairingOf } from "../machines/client"
import { machineKey } from "../machines/store"
import { useMachines } from "../machines/use-machines"
import { pageOf, wayOut } from "../page/pages"
import { openLink } from "../thread/links"
import { NoThread } from "../thread/parts"
import { Icon } from "../ui/icon"
import { Text } from "../ui/text"
import { BAR, color } from "../ui/theme"

import type { CommandId } from "../commands"

function useMachine(key: string) {
  const fact = useMachines().find((one) => one.key === key)
  const lists = useSyncExternalStore(threads.subscribe, threads.snapshot)
  const now = useSlowNow(5000)
  if (fact === undefined) return null
  const source = lists.find((one) => one.key === key)?.source
  return homeMachine(fact, source, null, now)
}

function Title({ title, machine }: { title: string; machine: string | null }) {
  const { width } = useWindowDimensions()
  return (
    <View
      accessible
      accessibilityRole="header"
      accessibilityLabel={machine === null ? title : `${title}. ${machine}`}
      style={[styles.title, { maxWidth: width - 136 }]}
    >
      <Text look="threadTitle" numberOfLines={1} maxFontSizeMultiplier={1.3}>
        {title}
      </Text>
      {machine === null ? null : (
        <View style={styles.machine}>
          <Icon as={Monitor} size={12} />
          <Text
            look="meta"
            tone="mutedFg"
            numberOfLines={1}
            maxFontSizeMultiplier={1.3}
            style={styles.name}
          >
            {machine}
          </Text>
        </View>
      )}
    </View>
  )
}

export function Page() {
  const {
    machine: runner,
    page: name,
    id,
  } = useLocalSearchParams<{ machine: string; page: string; id?: string }>()
  const router = useRouter()
  const isFront = useIsFocused()
  const { top } = useSafeAreaInsets()
  const key = machineKey(runner)
  const machine = useMachine(key)
  const open = useSyncExternalStore(machines.subscribe, () =>
    machines.open().find((one) => one.key === key),
  )
  const page = pageOf(name, id)
  const view = useRef<PageRef>(null)
  const [tries, setTries] = useState(0)
  const [state, setState] = useState<"opens" | "ready" | "failed">("opens")
  const [canGoBack, setCanGoBack] = useState(false)
  /** The page is at an address that the app opened itself. It goes out once. */
  const isOut = useRef(false)

  const again = () => {
    isOut.current = false
    setCanGoBack(false)
    setState("opens")
    setTries((count) => count + 1)
  }

  const moved = (url: string, canBack: boolean) => {
    setCanGoBack(canBack)
    const way = wayOut(url, id)
    if (way === null) {
      isOut.current = false
      return
    }
    if (isOut.current || !isFront) return
    isOut.current = true
    if (way.to === "leave") return router.back()
    if (way.to === "new-thread") router.push("/new-thread")
    else {
      router.push({
        pathname: "/thread/[machine]/[id]",
        params: { machine: runner, id: way.thread },
      })
    }
    // The page under the new screen goes back to where it was. A page that
    // took the place of its address has no way back, so it opens again.
    void view.current?.back().then((went) => {
      if (!went) again()
    })
  }

  const title = page?.title ?? ""
  const machineName = machine?.name ?? null
  const options = useMemo(
    () => ({
      headerShown: true,
      title: "",
      // oxlint-disable-next-line react/no-unstable-nested-components -- the header calls it as a function, and it is no component
      headerTitle: () => <Title title={title} machine={machineName} />,
      // While the page has a way back, the button and the swipe of the edge
      // are for the page. After that they are for the screen.
      gestureEnabled: !canGoBack,
      unstable_headerLeftItems: canGoBack
        ? () => [
            {
              type: "button" as const,
              label: "Back",
              accessibilityLabel: "Back",
              identifier: "page-back" satisfies CommandId,
              icon: {
                type: "sfSymbol" as const,
                name: "chevron.backward" as const,
              },
              onPress: () => void view.current?.back(),
            },
          ]
        : undefined,
    }),
    [title, machineName, canGoBack],
  )

  const isGone = machine === null || open === undefined
  // A page that is here already says itself that its machine went away.
  const isAway = machine?.isOff === true && state !== "ready"
  return (
    <View style={[styles.screen, { paddingTop: top + BAR }]}>
      <Stack.Screen options={options} />
      <View style={styles.line} />
      {page === null ? (
        <NoThread title="The app has no such page" text={null} onRetry={null} />
      ) : isGone ? (
        <NoThread
          title="No connection to this machine"
          text={machine?.offWords ?? "This phone is not paired to it now."}
          onRetry={null}
        />
      ) : state === "failed" || isAway ? (
        <NoThread
          title={`${page.title} did not open`}
          text={machine.isOff ? machine.offWords : null}
          retryId="reload-page"
          onRetry={again}
        />
      ) : (
        <PageView
          key={`${pairingOf(open)}:${page.path}:${tries}`}
          ref={view}
          runner={runner}
          path={page.path}
          agent={PHONE_APP_AGENT}
          onPlace={({ nativeEvent }) =>
            moved(nativeEvent.url, nativeEvent.canGoBack)
          }
          onReady={() => setState("ready")}
          onFail={() => setState("failed")}
          onLink={({ nativeEvent }) => openLink(nativeEvent.url)}
          style={styles.page}
        />
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.bg },
  line: { height: StyleSheet.hairlineWidth, backgroundColor: color.border },
  page: { flex: 1 },
  title: { alignItems: "center" },
  machine: { flexDirection: "row", alignItems: "center", gap: 5, marginTop: 1 },
  name: { flexShrink: 1 },
})
