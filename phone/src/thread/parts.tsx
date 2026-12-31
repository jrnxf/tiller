// The parts of the screen that are not a turn: the shape before the first
// answer, the line of older turns, a message that did not arrive, and "Latest".
import { ArrowDown, CircleX, WifiOff } from "lucide-react-native"
import { StyleSheet, View } from "react-native"
import Animated, {
  Easing,
  FadeIn,
  FadeOut,
  Keyframe,
  useReducedMotion,
} from "react-native-reanimated"

import { Button } from "../ui/button"
import { Icon } from "../ui/icon"
import { Press } from "../ui/press"
import { Ring } from "../ui/ring"
import { font, Text } from "../ui/text"
import { color, motion, radius, space } from "../ui/theme"
import { OwnerMessage } from "./message"

import type { EarlierTurns, Outgoing } from "@jrnxf/tiller/chat/client"
import type { DimensionValue } from "react-native"

import type { CommandId } from "../commands"

const easeOut = Easing.bezier(...motion.easeOut)

const comeIn = new Keyframe({
  0: { opacity: 0, transform: [{ scale: 0.95 }] },
  100: { opacity: 1, transform: [{ scale: 1 }], easing: easeOut },
}).duration(160)

const bars: readonly (readonly [DimensionValue, number])[] = [
  ["42%", 22],
  ["96%", 12],
  ["100%", 0],
  ["88%", 0],
  ["64%", 0],
]

export function ThreadSkeleton() {
  return (
    <View
      accessible
      accessibilityLabel="The thread is on its way"
      style={styles.skeleton}
    >
      <View style={styles.boneBubble} />
      {bars.map(([width, marginTop]) => (
        <View key={width?.toString()} style={[styles.line, { marginTop }]}>
          <View style={[styles.bone, { width }]} />
        </View>
      ))}
    </View>
  )
}

/** The whole screen when there is no thread to read. */
export function NoThread({
  title,
  text,
  onRetry,
  retryId = "reload-thread",
}: {
  title: string
  text: string | null
  onRetry: (() => void) | null
  retryId?: CommandId
}) {
  return (
    <View style={styles.none}>
      <Text look="rowTitleStrong" style={styles.center}>
        {title}
      </Text>
      {text === null ? null : (
        <Text look="note" tone="mutedFg" style={styles.center}>
          {text}
        </Text>
      )}
      {onRetry === null ? null : (
        <View style={styles.retry}>
          <Button
            id={retryId}
            label="Try again"
            look="outline"
            onPress={onRetry}
          />
        </View>
      )}
    </View>
  )
}

/** It keeps one height, so the turns under it stay where they are. */
export function EarlierRow({ earlier }: { earlier: EarlierTurns }) {
  if (earlier.failed) {
    return (
      <View style={styles.earlier}>
        <Text look="step" tone="mutedFg">
          Earlier messages did not load.
        </Text>
        <Press
          testID="show-earlier"
          onPress={() => earlier.load()}
          hitSlop={12}
        >
          <Text look="step" style={styles.medium}>
            Try again
          </Text>
        </Press>
      </View>
    )
  }
  return (
    <View
      accessible
      accessibilityLabel="Earlier messages"
      style={styles.earlier}
    >
      <Ring />
    </View>
  )
}

/** A message that is not in the log: it is on its way, or it did not arrive. */
export function UnsentRow({
  message,
  onRetry,
  onRemove,
}: {
  message: Outgoing
  onRetry: () => void
  onRemove: () => void
}) {
  const { draft } = message.command
  const isRefused = message.state === "refused"
  return (
    <View style={!isRefused && styles.faded}>
      <OwnerMessage
        message={{ type: "user.message", text: draft.text, draftId: draft.id }}
        at={null}
      />
      {isRefused ? (
        <Animated.View entering={FadeIn.duration(200).easing(easeOut)}>
          <View accessibilityRole="alert" style={styles.reason}>
            <Icon as={CircleX} size={14} tone="fail" />
            <Text look="step" tone="fail" style={styles.shrink}>
              {message.reason ?? "The message did not arrive."}
            </Text>
          </View>
          <View style={styles.buttons}>
            <Button
              id="remove-unsent"
              label="Remove"
              look="plain"
              onPress={onRemove}
            />
            <Button
              id="retry-send"
              label="Try again"
              look="outline"
              onPress={onRetry}
            />
          </View>
        </Animated.View>
      ) : null}
    </View>
  )
}

export function OffLine({ text }: { text: string }) {
  return (
    <View accessibilityRole="alert" style={styles.off}>
      <Icon as={WifiOff} size={15} />
      <Text look="step" tone="softFg" style={styles.shrink}>
        {text}
      </Text>
    </View>
  )
}

export function Latest({ onPress }: { onPress: () => void }) {
  const isStill = useReducedMotion()
  return (
    <Animated.View
      pointerEvents="box-none"
      entering={isStill ? FadeIn.duration(160) : comeIn}
      exiting={FadeOut.duration(120).easing(easeOut)}
      style={styles.latestRow}
    >
      <Press
        testID="show-latest"
        accessibilityLabel="Go to the latest message"
        hitSlop={8}
        onPress={onPress}
        style={styles.latest}
      >
        <Icon as={ArrowDown} size={14} tone="fg" />
        <Text look="step" style={styles.medium} maxFontSizeMultiplier={1.4}>
          Latest
        </Text>
      </Press>
    </Animated.View>
  )
}

const styles = StyleSheet.create({
  skeleton: { paddingHorizontal: space.column, paddingTop: 24 },
  boneBubble: {
    alignSelf: "flex-end",
    width: 248,
    height: 60,
    borderRadius: radius.bubble,
    backgroundColor: color.bone,
  },
  line: { height: 22, justifyContent: "center" },
  bone: { height: 12, borderRadius: 6, backgroundColor: color.bone },
  none: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 32,
    paddingBottom: 80,
  },
  center: { textAlign: "center" },
  retry: { marginTop: 10 },
  earlier: {
    height: 52,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  medium: { fontFamily: font.medium },
  faded: { opacity: 0.6 },
  reason: {
    flexDirection: "row",
    justifyContent: "flex-end",
    alignItems: "flex-start",
    gap: 6,
  },
  shrink: { flexShrink: 1 },
  buttons: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: space.buttonGap,
    marginTop: 8,
  },
  off: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    marginHorizontal: space.screen,
    marginBottom: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    borderCurve: "continuous",
    backgroundColor: color.fill,
  },
  latestRow: { alignItems: "center", marginBottom: 10 },
  latest: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 34,
    paddingLeft: 11,
    paddingRight: 14,
    borderWidth: 1,
    borderColor: color.borderStrong,
    borderRadius: 17,
    backgroundColor: color.bg,
    boxShadow: "0 2px 8px rgba(0, 0, 0, 0.08)",
  },
})
