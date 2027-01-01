import { CameraView, useCameraPermissions } from "expo-camera"
import { Stack, useRouter } from "expo-router"
import { SymbolView } from "expo-symbols"
import { useEffect, useRef, useState } from "react"
import { Linking, StyleSheet, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import Svg, { Path } from "react-native-svg"

import { readTarget } from "../machines/link"
import { usePair } from "../machines/use-pair"
import { problemWords } from "../machines/words"
import { Button } from "../ui/button"
import { GlassButton } from "../ui/glass-button"
import { Ring } from "../ui/ring"
import { Text } from "../ui/text"
import { dark, space } from "../ui/theme"

const FRAME = 230

const Frame = () => (
  <Svg width={FRAME} height={FRAME} viewBox="0 0 230 230" fill="none">
    <Path
      stroke="#ffffff"
      strokeWidth={4}
      strokeLinecap="round"
      d="M2 52V34A32 32 0 0 1 34 2h18M178 2h18a32 32 0 0 1 32 32v18M228 178v18a32 32 0 0 1-32 32h-18M52 228H34a32 32 0 0 1-32-32v-18"
    />
  </Svg>
)

/** The scanner. It is dark in each appearance, as the camera of iOS. */
export function PairScan() {
  const router = useRouter()
  const { top, bottom } = useSafeAreaInsets()
  const [permission, ask] = useCameraPermissions()
  const { step, reset, pair } = usePair()
  const [isOther, setOther] = useState(false)
  /** The camera reports a code in each frame. The first one counts. */
  const taken = useRef(false)

  const canAsk = permission?.status === "undetermined"
  useEffect(() => {
    if (canAsk) void ask()
  }, [canAsk, ask])

  function scanned(data: string) {
    if (taken.current) return
    const target = readTarget(data)
    if (target === null) return setOther(true)
    taken.current = true
    setOther(false)
    void pair(target)
  }

  function again() {
    taken.current = false
    setOther(false)
    reset()
  }

  const header = (
    <Stack.Screen
      options={{
        headerTintColor: dark.fg,
        headerUserInterfaceStyle: "dark",
        contentStyle: styles.screen,
        statusBarStyle: "light",
        unstable_headerLeftItems: () => [
          {
            type: "button",
            label: "Close",
            icon: { type: "sfSymbol", name: "xmark" },
            identifier: "close-scan",
            onPress: () => router.dismissTo("/"),
          },
        ],
      }}
    />
  )
  const paste = () => router.replace("/pair/link")

  if (permission?.granted === false && !canAsk) {
    return (
      <View style={styles.screen}>
        {header}
        <View style={styles.off}>
          <SymbolView name="camera.fill" size={50} tintColor={dark.mutedFg} />
          <Text look="screenTitle" style={[styles.title, styles.offTitle]}>
            The camera is off for tiller.
          </Text>
          <Text style={styles.hint}>
            Turn it on in Settings, or paste the link.
          </Text>
        </View>
        <View style={[styles.offButtons, { paddingBottom: bottom + 8 }]}>
          <Button
            id="open-settings"
            large
            onDark
            look="primary"
            label="Open Settings"
            onPress={() => void Linking.openSettings()}
          />
          <Button
            id="paste-link"
            large
            onDark
            look="plain"
            label="Paste the link"
            onPress={paste}
          />
        </View>
      </View>
    )
  }

  const busy = step.is === "busy"
  const title = busy
    ? "Pairing"
    : step.is === "failed"
      ? "Not paired"
      : "Point the camera at\nthe code on your Mac"
  const hint = busy
    ? step.host
    : step.is === "failed"
      ? problemWords(step.problem, "code")
      : isOther
        ? "This is not a pairing code of tiller."
        : "On the Mac: Settings, then Phone"

  return (
    <View style={styles.screen}>
      {header}
      {permission?.granted === true ? (
        <CameraView
          style={StyleSheet.absoluteFill}
          active={step.is !== "failed"}
          barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
          onBarcodeScanned={
            step.is === "ready" ? ({ data }) => scanned(data) : undefined
          }
        />
      ) : null}
      <View style={[styles.words, { paddingTop: top + 88 }]}>
        <View style={styles.head}>
          <Text
            look="screenTitle"
            accessibilityRole="header"
            style={styles.title}
          >
            {title}
          </Text>
        </View>
        <View style={styles.frame}>
          <Frame />
          {busy ? (
            <View style={styles.ring}>
              <Ring size={28} color={dark.fg} />
            </View>
          ) : null}
        </View>
        <Text accessibilityLiveRegion="polite" style={styles.hint}>
          {hint}
        </Text>
      </View>
      {busy ? null : (
        <View style={[styles.foot, { bottom: bottom + 10 }]}>
          {step.is === "failed" ? (
            <GlassButton
              id="scan-again"
              icon="qrcode.viewfinder"
              label="Scan again"
              onPress={again}
            />
          ) : null}
          <GlassButton
            id="paste-link"
            icon="link"
            label="Paste the link"
            onPress={paste}
          />
        </View>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#141516" },
  words: { flex: 1, alignItems: "center", paddingHorizontal: 40 },
  // Room for two lines, so the frame stays in its place for a short title.
  head: { minHeight: 56, justifyContent: "flex-end" },
  title: { color: dark.fg, textAlign: "center" },
  frame: {
    width: FRAME,
    height: FRAME,
    marginTop: 90,
    marginBottom: 33,
    alignItems: "center",
    justifyContent: "center",
  },
  ring: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    justifyContent: "center",
  },
  hint: { color: dark.softFg, textAlign: "center" },
  foot: {
    position: "absolute",
    left: 16,
    right: 16,
    flexDirection: "row",
    justifyContent: "center",
    gap: 10,
  },
  off: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingTop: 28,
    paddingHorizontal: 40,
  },
  offTitle: { marginTop: 12, marginBottom: 6 },
  offButtons: { paddingHorizontal: space.column, gap: 4 },
})
