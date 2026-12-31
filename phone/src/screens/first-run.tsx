import { Stack, useRouter } from "expo-router"
import { ScrollView, StyleSheet, useWindowDimensions, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"

import { Button } from "../ui/button"
import { Leaf } from "../ui/leaf"
import { font, Text } from "../ui/text"
import { color, space } from "../ui/theme"

import type { ReactNode } from "react"

const Strong = ({ children }: { children: string }) => (
  <Text look="rowTitle" style={{ fontFamily: font.strong }}>
    {children}
  </Text>
)

/** The box of a number, as high as one line of the text beside it. */
const NUMBER = 22

function Step({ at, children }: { at: number; children: ReactNode }) {
  const { fontScale } = useWindowDimensions()
  // The number stays beside the middle of the first line of large text.
  const marginTop = Math.max(0, (NUMBER * fontScale - NUMBER) / 2)
  return (
    <View style={styles.step}>
      <View style={[styles.number, { marginTop }]}>
        <Text
          look="meta"
          tone="mutedFg"
          maxFontSizeMultiplier={1.2}
          style={{ fontFamily: font.medium }}
        >
          {at}
        </Text>
      </View>
      <Text look="rowTitle" style={styles.words}>
        {children}
      </Text>
    </View>
  )
}

/** The app with no machine. */
export function FirstRun() {
  const router = useRouter()
  const { top, bottom } = useSafeAreaInsets()
  return (
    <>
      <Stack.Screen
        // Home has the same route, and its options stay when it leaves. An
        // empty header, because a hidden one keeps the search field of Home.
        options={{
          headerShown: true,
          title: "",
          scrollEdgeEffects: {
            top: "automatic",
            bottom: "automatic",
            left: "automatic",
            right: "automatic",
          },
          headerSearchBarOptions: undefined,
          unstable_headerRightItems: undefined,
        }}
      />
      <ScrollView
        contentContainerStyle={[
          styles.page,
          { paddingTop: top + 16, paddingBottom: bottom + 8 },
        ]}
        alwaysBounceVertical={false}
      >
        <View style={styles.above} />
        <Leaf />
        <Text
          look="screenTitle"
          accessibilityRole="header"
          style={styles.title}
        >
          Connect to your Mac
        </Text>
        <Text look="lead" tone="mutedFg" style={styles.lead}>
          Your threads stay on your Mac. This phone reads them and sends your
          answers.
        </Text>
        <View style={styles.steps}>
          <Step at={1}>Open tiller on your Mac.</Step>
          <Step at={2}>
            Select <Strong>Settings</Strong>, then <Strong>Phone</Strong>.
          </Step>
          <Step at={3}>
            Select <Strong>Pair a phone</Strong>. A code shows.
          </Step>
        </View>
        <View style={styles.below} />
        <View style={styles.buttons}>
          <Button
            id="scan-code"
            large
            look="primary"
            label="Scan the code"
            onPress={() => router.push("/pair/scan")}
          />
          <Button
            id="paste-link"
            large
            look="plain"
            label="Paste the link"
            onPress={() => router.push("/pair/link")}
          />
        </View>
      </ScrollView>
    </>
  )
}

const styles = StyleSheet.create({
  page: { flexGrow: 1, paddingHorizontal: space.column },
  // The text sits a bit above the middle, on a screen of each height.
  above: { flexGrow: 122 },
  below: { flexGrow: 213, minHeight: 32 },
  title: { marginTop: 28 },
  lead: { marginTop: 8 },
  steps: { marginTop: 32, gap: 14 },
  step: { flexDirection: "row", gap: 12 },
  number: {
    width: NUMBER,
    height: NUMBER,
    borderRadius: 7,
    borderCurve: "continuous",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.fill,
  },
  words: { flex: 1 },
  buttons: { gap: 4 },
})
