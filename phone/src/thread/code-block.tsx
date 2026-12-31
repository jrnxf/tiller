import * as Clipboard from "expo-clipboard"
import { Check, Copy } from "lucide-react-native"
import { useEffect, useRef, useState, type ReactNode } from "react"
import { ScrollView, StyleSheet, View } from "react-native"

import { haptic } from "../ui/haptics"
import { Icon } from "../ui/icon"
import { Press } from "../ui/press"
import { font, Text } from "../ui/text"
import { color, radius } from "../ui/theme"

import type { CommandId } from "../commands"

/** How long the check of a copy shows. */
const COPIED_MS = 1500

/** Copies a text, and shows a check in its place for a moment. */
export function CopyButton({
  id,
  text,
  label = "Copy",
  size = 14,
}: {
  id: CommandId
  text: string
  label?: string
  size?: number
}) {
  const [isCopied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  return (
    <Press
      testID={id}
      accessibilityLabel={isCopied ? "Copied" : label}
      hitSlop={14}
      onPress={() => {
        void Clipboard.setStringAsync(text)
        haptic("pick")
        setCopied(true)
        clearTimeout(timer.current)
        timer.current = setTimeout(() => setCopied(false), COPIED_MS)
      }}
    >
      <Icon as={isCopied ? Check : Copy} size={size} />
    </Press>
  )
}

/** The box of a code block and of a diff: a head line and what is under it. */
export function CodeBox({
  title,
  end,
  children,
}: {
  title: string
  end: ReactNode
  children: ReactNode
}) {
  return (
    <View style={styles.box}>
      <View style={styles.head}>
        <Text
          look="meta"
          tone="mutedFg"
          numberOfLines={1}
          ellipsizeMode="middle"
          style={styles.title}
        >
          {title}
        </Text>
        {end}
      </View>
      {children}
    </View>
  )
}

/** Code as it is. A long line scrolls sideways. */
export function CodeLines({ code }: { code: string }) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.code}
    >
      <Text look="command">{code}</Text>
    </ScrollView>
  )
}

export function CodeBlock({
  code,
  language,
}: {
  code: string
  language: string
}) {
  const text = code.replace(/\n$/, "")
  return (
    <CodeBox
      title={language === "" ? "Code" : language}
      end={<CopyButton id="copy-code" label="Copy the code" text={text} />}
    >
      <CodeLines code={text} />
    </CodeBox>
  )
}

const styles = StyleSheet.create({
  box: {
    borderWidth: 1,
    borderColor: color.border,
    backgroundColor: color.subtle,
    borderRadius: radius.code,
    borderCurve: "continuous",
    overflow: "hidden",
  },
  head: {
    minHeight: 36,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    borderBottomWidth: 1,
    borderBottomColor: color.border,
  },
  title: { flex: 1, fontFamily: font.mono },
  code: { paddingHorizontal: 12, paddingVertical: 10 },
})
