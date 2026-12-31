// A new thread: where it works, who does it, and the first message. After Send
// the sheet goes down and the thread is under it.
import { Stack, useFocusEffect, useRouter } from "expo-router"
import { useCallback, useRef } from "react"
import { ScrollView, StyleSheet, TextInput, View } from "react-native"
import {
  KeyboardStickyView,
  useKeyboardState,
} from "react-native-keyboard-controller"
import { useSafeAreaInsets } from "react-native-safe-area-context"

import { PlaceCard } from "../new-thread/place-card"
import {
  NewThreadContext,
  useNewThread,
  useNewThreadView,
} from "../new-thread/use-new-thread"
import {
  composer,
  ModelPick,
  ModePick,
  PickText,
  roomUnder,
  SendCircle,
  useLimitText,
} from "../thread/composer-parts"
import { PickMenu } from "../thread/pick-menu"
import { ErrorLine } from "../ui/error-line"
import { useSheet } from "../ui/sheet"
import { font, Text } from "../ui/text"
import { color, space } from "../ui/theme"

import type { FieldRef } from "../thread/composer"

/** The rows can scroll out from under the composer. */
const COMPOSER_ROOM = 120

/** The sheet, with the pages that it has. */
export function NewThreadSheet() {
  const router = useRouter()
  const view = useNewThread()
  useSheet(() => router.dismissTo("/"))
  return (
    <NewThreadContext value={view}>
      <Stack
        screenOptions={{
          contentStyle: { backgroundColor: color.bg },
          headerTintColor: color.fg,
          headerBackButtonDisplayMode: "minimal",
          headerShadowVisible: false,
          headerTransparent: true,
          headerTitleStyle: { fontFamily: font.strong, fontSize: 17 },
        }}
      />
    </NewThreadContext>
  )
}

export function NewThread() {
  const router = useRouter()
  const { line } = useNewThreadView()
  const field = useRef<FieldRef>(null)
  // The inset of the system also scrolls, although the field is not in here.
  const keyboard = useKeyboardState(({ height }) => height)
  // Also on the way back from the projects.
  useFocusEffect(
    useCallback(() => {
      const input = field.current
      input?.focus()
      return () => input?.blur()
    }, []),
  )
  return (
    // A sheet sizes a scroll view that is its own child, and then puts it in
    // the wrong place. So this box stays a real view.
    <View collapsable={false} style={styles.screen}>
      <Stack.Screen
        options={{
          title: "New thread",
          unstable_headerLeftItems: () => [
            {
              type: "button",
              label: "Close",
              identifier: "close-new-thread",
              icon: { type: "sfSymbol", name: "xmark" },
              onPress: () => router.back(),
            },
          ],
        }}
      />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        // The menus of the rows are native, so "handled" does not see them.
        keyboardShouldPersistTaps="always"
        contentContainerStyle={[
          styles.place,
          { paddingBottom: COMPOSER_ROOM + keyboard },
        ]}
      >
        <PlaceCard onProject={() => router.push("/new-thread/project")} />
        {line === null ? null : (
          <View style={styles.line}>
            {line.isError === true ? (
              <ErrorLine>{line.text}</ErrorLine>
            ) : (
              <Text look="step" tone="mutedFg" accessibilityRole="alert">
                {line.text}
              </Text>
            )}
          </View>
        )}
      </ScrollView>
      <Composer field={field} />
    </View>
  )
}

function Composer({ field }: { field: React.RefObject<FieldRef | null> }) {
  const insets = useSafeAreaInsets()
  const bottom = Math.max(insets.bottom, 12)
  const view = useNewThreadView()
  const { agentPick, modePick, modelPick, isBusy, provider } = view
  const limit = useLimitText(view.reads, provider?.id ?? null)
  return (
    <KeyboardStickyView
      offset={{ closed: 0, opened: bottom - 8 }}
      style={[styles.dock, { paddingBottom: roomUnder(bottom, limit) }]}
      pointerEvents="box-none"
    >
      <View style={composer.box}>
        <TextInput
          ref={field}
          testID="message-field"
          accessibilityLabel="First message"
          placeholder="What should the agent do?"
          placeholderTextColor={color.mutedFg}
          multiline
          value={view.text}
          onChangeText={view.setText}
          style={composer.field}
        />
        <View style={composer.row}>
          <View style={composer.space} />
          {agentPick === null ? null : (
            <PickMenu
              id="pick-agent"
              title="Agent"
              label={`Agent ${agentPick.label}`}
              disabled={isBusy || agentPick.choices.length < 2}
              groups={[
                {
                  choices: view.providers.map(
                    ({ id, label, ready, reason }) => ({
                      value: id,
                      label,
                      line: ready ? null : (reason ?? "Not ready"),
                      isOn: id === agentPick.value,
                    }),
                  ),
                  onPick: view.pickAgent,
                },
              ]}
              style={composer.model}
            >
              <PickText>{agentPick.label}</PickText>
            </PickMenu>
          )}
          {modePick === null ? null : (
            <ModePick
              mode={modePick}
              disabled={isBusy}
              onPick={(_, value) => view.pickMode(value)}
            />
          )}
          {modelPick === null ? null : (
            <ModelPick
              model={modelPick}
              disabled={isBusy}
              onPick={view.pickModel}
            />
          )}
          <SendCircle
            label="Send"
            isOff={!view.canSend && !isBusy}
            isBusy={isBusy}
            onPress={view.send}
          />
        </View>
      </View>
      {limit === null ? null : (
        <Text
          look="meta"
          tone="mutedFg"
          numberOfLines={2}
          style={composer.limit}
        >
          {limit}
        </Text>
      )}
    </KeyboardStickyView>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.bg },
  place: { paddingHorizontal: space.screen, paddingTop: 6 },
  line: { marginTop: 12, marginHorizontal: 2 },
  dock: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: space.composerX,
  },
})
