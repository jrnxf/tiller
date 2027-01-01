import { Stack, useRouter } from "expo-router"
import { Monitor } from "lucide-react-native"
import { useEffect, useState } from "react"
import {
  Alert,
  Linking,
  ScrollView,
  StyleSheet,
  Switch,
  View,
} from "react-native"

import { alerts, machines, pairing } from "../machines"
import { NotDeleted } from "../machines/store"
import {
  useAlertsState,
  useMachineViews,
  type MachineView,
} from "../machines/use-machines"
import { newThread } from "../new-thread"
import { forgetDrafts } from "../thread/drafts"
import { Button } from "../ui/button"
import { cardRow, CardRow, RowCard } from "../ui/card"
import { Icon } from "../ui/icon"
import { PressRow } from "../ui/press"
import { Ring } from "../ui/ring"
import { Text } from "../ui/text"
import { color, space } from "../ui/theme"

import type { CommandId } from "../commands"
import type { MachineState } from "../machines/words"
import type { ColorName } from "../ui/tokens"

const dots: Record<MachineState, ColorName> = {
  connected: "pass",
  connecting: "mutedFg",
  away: "mutedFg",
  "signed-out": "attnDot",
  replaced: "attnDot",
  "update-app": "attnDot",
  "update-runner": "attnDot",
}

const THERE = "Remove it there too: Settings, then Phone."

/** The messages and new threads on this phone that the machine did not get. */
function lostWords(key: string): string[] {
  const machine = machines.open().find((one) => one.key === key)
  const count = machine?.outbox.snapshot().rows.length ?? 0
  if (count === 0) return []
  return [
    count === 1
      ? "1 message that waits for it will be deleted."
      : `${count} messages that wait for it will be deleted.`,
  ]
}

function confirmRemove({ key, name, state }: MachineView, remove: () => void) {
  const gone = `This phone can no longer open its threads. Its threads stay on ${name}.`
  const listed = `${name} does not answer now, so this phone stays in its list and can still get its alerts, with no text. ${THERE}`
  Alert.alert(
    `Remove ${name}?`,
    [gone, ...lostWords(key), ...(state === "away" ? [listed] : [])].join(
      "\n\n",
    ),
    [
      { text: "Cancel", style: "cancel" },
      { text: "Remove", style: "destructive", onPress: remove },
    ],
  )
}

/** What the owner does about a machine that the app cannot use. */
function Fix({ machine }: { machine: MachineView }) {
  const router = useRouter()
  const { state, name } = machine
  if (state === "update-app") {
    return (
      <Note text="Its tiller is newer than this app.">
        <Button
          id="open-testflight"
          look="primary"
          label="Open TestFlight"
          onPress={() => {
            Linking.openURL("itms-beta://").catch(() =>
              Linking.openURL("https://testflight.apple.com"),
            )
          }}
        />
      </Note>
    )
  }
  if (state === "update-runner") {
    return (
      <Note
        text={`Its tiller is too old for this app. Update tiller on ${name}.`}
      />
    )
  }
  if (state === "signed-out" || state === "replaced") {
    return (
      <Note
        text={
          state === "replaced"
            ? "Pair again at its new address, or remove it."
            : `This phone is not in the list of ${name} any more.`
        }
      >
        <Button
          id="pair-again"
          look="primary"
          label="Pair again"
          onPress={() => router.push("/pair/scan")}
        />
      </Note>
    )
  }
  return null
}

function Note({
  text,
  children,
}: {
  text: string
  children?: React.ReactNode
}) {
  return (
    <CardRow style={styles.note}>
      <Text look="note" tone="mutedFg">
        {text}
      </Text>
      {children}
    </CardRow>
  )
}

/** The switch of the alerts of a machine, and why none comes. */
function AlertsRow({ machine }: { machine: MachineView }) {
  const { name, runner } = machine
  const { permission, trouble } = useAlertsState()
  const isOff = permission === "off"
  const isOn = machine.alerts && permission === "on"
  const why = isOn ? trouble.get(runner) : undefined
  const note = isOff
    ? "Alerts are off for tiller in iOS Settings."
    : why === "no-key"
      ? `${name} cannot send alerts yet. On a Mac, set them up in Settings, then Phone. On a machine with no screen, run tiller-runner apple-key.`
      : why === "refused"
        ? `${name} did not take this phone for alerts. Update tiller on ${name}.`
        : null

  function turn(on: boolean) {
    machines.setAlerts(runner, on)
    if (on) void alerts.ask()
  }

  return (
    <CardRow style={styles.alerts}>
      <View style={styles.alertsLine}>
        <View style={styles.names}>
          <Text look="rowTitle">Alerts</Text>
          {note === null ? null : (
            <Text look="step" tone="mutedFg">
              {note}
            </Text>
          )}
        </View>
        <Switch
          testID={"machine-alerts" satisfies CommandId}
          accessibilityLabel={`Alerts of ${name}`}
          value={isOn}
          disabled={isOff || permission === null}
          onValueChange={turn}
        />
      </View>
      {isOff ? (
        <Button
          id="open-settings"
          label="Open Settings"
          onPress={() => void Linking.openSettings()}
        />
      ) : null}
    </CardRow>
  )
}

function MachineCard({ machine }: { machine: MachineView }) {
  const [isLeaving, setLeaving] = useState(false)
  const { key, name, runner, state, words } = machine

  async function remove() {
    setLeaving(true)
    const wasListed = state !== "signed-out"
    let ended: boolean
    try {
      ended = await pairing.remove(runner)
    } catch (error) {
      setLeaving(false)
      Alert.alert(
        `${name} is still here`,
        error instanceof NotDeleted
          ? "This phone could not delete all of its threads and messages. Try again."
          : "Unlock this phone, then try again.",
      )
      return
    }
    // A machine that signed this phone out keeps them for the next pairing.
    forgetDrafts(key)
    newThread.forget(key)
    // The alert before it said this already for a machine that was away.
    if (ended || !wasListed || state === "away") return
    Alert.alert(
      state === "replaced"
        ? `${name} is not at that address`
        : `${name} did not answer`,
      `This phone has no key for ${name} any more, but it stays in the list of ${name}. ${THERE}`,
    )
  }

  return (
    <RowCard>
      <CardRow>
        <Icon as={Monitor} size={18} stroke={1.75} />
        <View style={styles.names}>
          <Text look="rowTitleStrong">{name}</Text>
          <View style={styles.state}>
            <View
              style={[styles.dot, { backgroundColor: color[dots[state]] }]}
            />
            <Text look="step" tone="mutedFg" style={styles.words}>
              {words}
            </Text>
          </View>
        </View>
      </CardRow>
      {state === "connected" || state === "connecting" || state === "away" ? (
        <AlertsRow machine={machine} />
      ) : (
        <Fix machine={machine} />
      )}
      <PressRow
        testID="remove-machine"
        accessibilityLabel={`Remove ${name}`}
        disabled={isLeaving}
        onPress={() => confirmRemove(machine, () => void remove())}
        style={cardRow}
      >
        <Text look="rowTitle" tone="fail" style={styles.words}>
          Remove
        </Text>
        {isLeaving ? <Ring /> : null}
      </PressRow>
    </RowCard>
  )
}

export function Machines() {
  const router = useRouter()
  const views = useMachineViews()
  const isEmpty = views.length === 0
  // The first screen says how to connect a machine.
  useEffect(() => {
    if (isEmpty) router.dismissTo("/")
  }, [isEmpty, router])
  return (
    <>
      <Stack.Screen
        options={{
          headerShown: true,
          title: "Machines",
          unstable_headerRightItems: () => [
            {
              type: "button",
              label: "Add a machine",
              icon: { type: "sfSymbol", name: "plus" },
              identifier: "add-machine",
              onPress: () => router.push("/pair/scan"),
            },
          ],
        }}
      />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.list}
      >
        {views.map((machine) => (
          <MachineCard key={machine.key} machine={machine} />
        ))}
      </ScrollView>
    </>
  )
}

const styles = StyleSheet.create({
  list: { paddingHorizontal: space.screen, paddingVertical: 10, gap: 12 },
  names: { flex: 1 },
  state: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  words: { flex: 1 },
  alerts: {
    flexDirection: "column",
    alignItems: "stretch",
    justifyContent: "center",
    gap: 10,
  },
  alertsLine: { flexDirection: "row", alignItems: "center", gap: 10 },
  note: {
    flexDirection: "column",
    alignItems: "flex-start",
    justifyContent: "center",
    gap: 8,
    paddingTop: 10,
    paddingBottom: 12,
  },
})
