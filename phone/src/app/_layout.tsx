import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from "expo-router"
import { useEffect } from "react"
import { Alert, AppState, useColorScheme } from "react-native"
import { GestureHandlerRootView } from "react-native-gesture-handler"
import { KeyboardProvider } from "react-native-keyboard-controller"

import live from "../../modules/tiller-live"
import { useAlertTap } from "../alerts"
import { alerts, machines, threads } from "../machines"
import { outboxLoss } from "../machines/device"
import { outgoing } from "../thread/send"
import { font } from "../ui/text"
import { color } from "../ui/theme"

// A pairing link that starts the app opens over the first screen.
export const unstable_settings = { anchor: "index" }

/** Each machine is followed while the app is in front. */
function useFollow() {
  useEffect(() => {
    const look = (state?: string | null) => {
      if (state === "background") {
        // What the owner did in the app shows on the Home Screen too.
        live.reloadWidgets()
        return threads.pause()
      }
      if (state !== "active") return
      machines.wake()
      threads.follow()
      // The owner can change the permission in Settings.
      alerts.check()
      // The end of an activity can get lost on its way.
      void live.check().catch(() => undefined)
    }
    look(AppState.currentState)
    const listener = AppState.addEventListener("change", look)
    return () => {
      listener.remove()
      threads.pause()
    }
  }, [])
}

/** A machine that left takes its messages out of the memory of the app too. */
function useLeft() {
  useEffect(
    () =>
      machines.subscribe(() =>
        outgoing.keepOnly(machines.open().map(({ key }) => key)),
      ),
    [],
  )
}

/** A message that waited can be gone, and only the owner knows its words. */
function useOutboxLoss() {
  useEffect(() => {
    const tell = () => {
      if (AppState.currentState !== "active" || !outboxLoss.take()) return
      Alert.alert(
        "Messages that waited can be lost",
        "The file that kept them on this phone was damaged. Look in your threads, and send again what is not there.",
      )
    }
    tell()
    const stop = outboxLoss.subscribe(tell)
    const listener = AppState.addEventListener("change", tell)
    return () => {
      stop()
      listener.remove()
    }
  }, [])
}

export default function Layout() {
  useFollow()
  useLeft()
  useOutboxLoss()
  useAlertTap()
  // The native bars take light or dark from this theme. The colors of the app
  // come from ui/theme.ts.
  const theme = useColorScheme() === "dark" ? DarkTheme : DefaultTheme
  return (
    <GestureHandlerRootView>
      {/* A preload of the keyboard holds the first screen for about 0.2s. */}
      <KeyboardProvider preload={false}>
        <ThemeProvider value={theme}>
          <Stack
            screenOptions={{
              contentStyle: { backgroundColor: color.bg },
              headerTintColor: color.fg,
              headerBackButtonDisplayMode: "minimal",
              headerShadowVisible: false,
              headerTransparent: true,
              // The rows under the bar must not run through its title.
              scrollEdgeEffects: {
                top: "hard",
                bottom: "automatic",
                left: "automatic",
                right: "automatic",
              },
              headerTitleStyle: { fontFamily: font.strong, fontSize: 17 },
            }}
          >
            <Stack.Screen name="index" options={{ title: "" }} />
            <Stack.Screen name="machines" options={{ title: "Machines" }} />
            <Stack.Screen
              name="thread/[machine]/[id]"
              options={{ title: "" }}
            />
            <Stack.Screen
              name="details/[machine]/[id]"
              options={{
                presentation: "formSheet",
                sheetAllowedDetents: "fitToContents",
                sheetGrabberVisible: false,
                title: "Details",
              }}
            />
            <Stack.Screen
              name="page/[machine]/[page]"
              options={{ title: "" }}
            />
            <Stack.Screen
              name="new-thread"
              options={{
                presentation: "formSheet",
                sheetAllowedDetents: [1],
                sheetGrabberVisible: true,
                headerShown: false,
              }}
            />
            <Stack.Screen
              name="pair/index"
              options={{ title: "Paste the link" }}
            />
            {/* No modal: a link that opens over a modal would be one too, with no
          way back. */}
            <Stack.Screen
              name="pair/scan"
              options={{ animation: "slide_from_bottom", title: "" }}
            />
            <Stack.Screen
              name="pair/link"
              options={{ title: "Paste the link" }}
            />
          </Stack>
        </ThemeProvider>
      </KeyboardProvider>
    </GestureHandlerRootView>
  )
}
