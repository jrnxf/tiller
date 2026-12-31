import { pairingLink } from "@shared/access/pairing-code"
import { ClipboardPasteButton } from "expo-clipboard"
import { useEffect, useRef, useState } from "react"
import {
  Alert,
  KeyboardAvoidingView,
  ScrollView,
  StyleSheet,
  TextInput,
  useColorScheme,
  useWindowDimensions,
  View,
} from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"

import { readAppLink, readTarget } from "../machines/link"
import { usePair } from "../machines/use-pair"
import { NOT_A_LINK, problemWords } from "../machines/words"
import { Button } from "../ui/button"
import { ErrorLine } from "../ui/error-line"
import { font, Text } from "../ui/text"
import { color, height, radius, space } from "../ui/theme"
import { colors } from "../ui/tokens"

import type { PairTarget } from "../machines/pairing"

/**
 * A link can come from anyone. So the app sends nothing before the owner read
 * where it goes and said yes.
 */
function confirmPair({ origin }: PairTarget, pair: () => void) {
  Alert.alert(
    "Pair with this Mac?",
    `The link goes to ${new URL(origin).host}. Pair only if you made this link.`,
    [
      { text: "Cancel", style: "cancel" },
      { text: "Pair", onPress: pair },
    ],
  )
}

/** `opened`: the parts of a link that opened the app. */
export function PairLink({
  opened,
}: {
  opened?: { at: string; code: string }
}) {
  const { bottom } = useSafeAreaInsets()
  const isDark = useColorScheme() === "dark"
  // iOS draws a plain blue box for a paste button that its label does not fit.
  const { fontScale } = useWindowDimensions()
  const isBig = fontScale > 1.15
  const side = Math.round(36 * Math.max(1, fontScale))
  // iOS can give the same link again, and React can mount this twice. One link
  // asks one time. A link that comes during a pairing waits for its end.
  const link = opened ? `${opened.at}#${opened.code}` : ""
  const asked = useRef("")
  const newest = useRef("")
  useEffect(() => {
    newest.current = link
  }, [link])
  const { step, reset, pair } = usePair(() => newest.current !== asked.current)
  const given = opened && readAppLink(opened.at, opened.code)
  const [text, setText] = useState(() =>
    given ? pairingLink(given.origin, given.code) : "",
  )
  const [isWrong, setWrong] = useState(given === null)
  const busy = step.is === "busy"
  const error = isWrong
    ? NOT_A_LINK
    : step.is === "failed"
      ? problemWords(step.problem, "link")
      : null

  function change(next: string) {
    setText(next)
    setWrong(false)
    reset()
  }

  function ask(link: string) {
    const target = readTarget(link)
    if (target === null) return setWrong(true)
    confirmPair(target, () => void pair(target))
  }

  useEffect(() => {
    if (link === "" || busy || asked.current === link) return
    asked.current = link
    const openedText = given ? pairingLink(given.origin, given.code) : ""
    change(openedText)
    ask(openedText)
  })

  return (
    <KeyboardAvoidingView behavior="padding" style={styles.screen}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.page}
        alwaysBounceVertical={false}
      >
        <Text look="largeTitle" accessibilityRole="header">
          Paste the link
        </Text>
        <Text look="lead" tone="mutedFg" style={styles.lead}>
          On the Mac, select Copy link. Then paste it here.
        </Text>
        <View style={[styles.field, error !== null && styles.bad]}>
          <TextInput
            testID="pair-link-field"
            accessibilityLabel="Pairing link"
            value={text}
            onChangeText={change}
            onSubmitEditing={() => ask(text)}
            editable={!busy}
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            inputMode="url"
            returnKeyType="go"
            enablesReturnKeyAutomatically
            placeholder="Link from your Mac"
            placeholderTextColor={color.mutedFg}
            selectionColor={color.fg}
            style={[styles.input, text !== "" && styles.typed]}
          />
          <ClipboardPasteButton
            key={isBig ? "icon" : "label"}
            displayMode={isBig ? "iconOnly" : "iconAndLabel"}
            acceptedContentTypes={["plain-text", "url"]}
            cornerStyle="medium"
            backgroundColor={colors.fill[isDark ? 1 : 0]}
            foregroundColor={colors.fg[isDark ? 1 : 0]}
            style={isBig ? { width: side, height: side } : styles.paste}
            onPress={(paste) => {
              if (paste.type !== "text" || busy) return
              change(paste.text)
              ask(paste.text)
            }}
          />
        </View>
        {error === null ? null : (
          <View style={styles.error}>
            <ErrorLine>{error}</ErrorLine>
          </View>
        )}
      </ScrollView>
      <View style={[styles.foot, { paddingBottom: Math.max(bottom, 16) + 8 }]}>
        <Button
          id="pair-link"
          large
          look="primary"
          label="Pair"
          disabled={text.trim() === ""}
          busy={busy}
          onPress={() => ask(text)}
        />
      </View>
    </KeyboardAvoidingView>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  page: { paddingHorizontal: space.column, paddingTop: 14, paddingBottom: 16 },
  lead: { marginTop: 8 },
  field: {
    marginTop: 22,
    minHeight: height.field,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingLeft: 14,
    paddingRight: 6,
    borderWidth: 1,
    borderColor: color.borderStrong,
    borderRadius: radius.field,
    borderCurve: "continuous",
    backgroundColor: color.card,
  },
  bad: {
    borderColor: color.fail,
    boxShadow: [
      { offsetX: 0, offsetY: 0, spreadDistance: 3, color: color.failSoft },
    ],
  },
  input: {
    flex: 1,
    paddingVertical: 12,
    fontFamily: font.regular,
    fontSize: 16,
    color: color.fg,
  },
  typed: { fontFamily: font.mono, fontSize: 15 },
  paste: { width: 92, height: 36 },
  error: { marginTop: 10 },
  foot: { paddingHorizontal: space.column, paddingTop: 8 },
})
