// The composer of a thread: the words, the mode, the model, and one button
// that sends or stops.
import { limitLine } from "@shared/limits/limits-view"
import { ArrowUp, ChevronDown, Shield } from "lucide-react-native"
import { useEffect, useState, type ComponentRef, type RefObject } from "react"
import { StyleSheet, TextInput, View } from "react-native"

import { useClockValue } from "../home/clock"
import { Icon } from "../ui/icon"
import { Press } from "../ui/press"
import { Ring } from "../ui/ring"
import { font, Text } from "../ui/text"
import { color, radius, space } from "../ui/theme"
import { PickMenu } from "./pick-menu"
import { Queue } from "./queue"
import { composerLine, sendOff } from "./tints"

import type { PickView } from "@jrnxf/tiller/chat/client"
import type { PlanLimits } from "@jrnxf/tiller/chat/protocol"

import type { MachineReads } from "../machines/client"
import type { Compose } from "./compose"

export type FieldRef = ComponentRef<typeof TextInput>

/** The runner keeps the limits in memory, so a read is cheap. */
const LIMITS_EACH_MS = 60_000

function useLimits(reads: MachineReads): readonly PlanLimits[] {
  const [limits, setLimits] = useState<readonly PlanLimits[]>([])
  useEffect(() => {
    let isOn = true
    const read = () =>
      reads.limits().then(
        (next) => {
          if (isOn) setLimits(next)
        },
        // The line is a help, so an old one or none is fine.
        () => undefined,
      )
    void read()
    const timer = setInterval(() => void read(), LIMITS_EACH_MS)
    return () => {
      isOn = false
      clearInterval(timer)
    }
  }, [reads])
  return limits
}

export function Composer({
  compose,
  reads,
  provider,
  placeholder,
  field,
  bottom,
}: {
  compose: Compose
  reads: MachineReads
  provider: string | null
  placeholder: string
  field: RefObject<FieldRef | null>
  /** The room under the box while the keyboard is down. */
  bottom: number
}) {
  const { text, setText, error, controls, mode, model, ways, isEmpty } = compose
  const limits = useLimits(reads)
  const limit = useClockValue((now) =>
    provider === null ? null : (limitLine(limits, provider, now)?.text ?? null),
  )
  const line =
    controls.off && controls.reason !== null ? controls.reason : error
  return (
    <View style={{ paddingHorizontal: space.composerX }}>
      <Queue compose={compose} />
      <View style={styles.box}>
        <TextInput
          ref={field}
          testID="message-field"
          accessibilityLabel="Message"
          placeholder={placeholder}
          placeholderTextColor={color.mutedFg}
          multiline
          value={text}
          onChangeText={(next) => {
            setText(next)
            if (error !== null) compose.setError(null)
          }}
          style={styles.field}
        />
        {line === null ? null : (
          <Text
            look="step"
            tone={controls.off ? "mutedFg" : "fail"}
            accessibilityRole="alert"
            style={styles.line}
          >
            {line}
          </Text>
        )}
        <View style={styles.row}>
          {!isEmpty && ways.length > 1 ? (
            <PickMenu
              id="send-way"
              title="Send"
              label="Pick how the message goes"
              groups={[
                {
                  choices: ways.map(({ how, label, line: hint }) => ({
                    value: how,
                    label,
                    line: hint,
                    isOn: false,
                  })),
                  onPick: (value) => {
                    const way = ways.find(({ how }) => how === value)
                    if (way !== undefined) compose.submit(way.how)
                  },
                },
              ]}
              style={styles.pick}
            >
              <Text look="step" tone="mutedFg" style={styles.pickText}>
                {compose.primary?.label ?? "Send"}
              </Text>
              <Icon as={ChevronDown} size={13} />
            </PickMenu>
          ) : null}
          <View style={styles.space} />
          {mode === null ? null : (
            <PickMenu
              id="pick-mode"
              title="Mode"
              label={`Mode ${shownOf(mode)}`}
              disabled={controls.off}
              groups={[groupOf(mode, compose)]}
              style={styles.pick}
            >
              <Icon as={Shield} size={14} />
              <Text
                look="step"
                tone="mutedFg"
                numberOfLines={1}
                style={styles.pickText}
              >
                {shownOf(mode)}
              </Text>
            </PickMenu>
          )}
          {model === null ? null : (
            <PickMenu
              id="pick-model"
              title="Model"
              label={`Model ${shownOf(model)}`}
              disabled={controls.off}
              groups={[
                groupOf(model, compose),
                ...(model.effort === undefined
                  ? []
                  : [{ title: "Effort", ...groupOf(model.effort, compose) }]),
              ]}
              // A long name gives way, so Send stays where it is.
              style={styles.model}
            >
              <Text
                look="step"
                tone="mutedFg"
                numberOfLines={1}
                style={styles.pickText}
              >
                {shownOf(model)}
              </Text>
            </PickMenu>
          )}
          <SendButton compose={compose} />
        </View>
      </View>
      {limit === null ? null : (
        <Text look="meta" tone="mutedFg" numberOfLines={2} style={styles.limit}>
          {limit}
        </Text>
      )}
      <View
        style={{ height: limit === null ? bottom : Math.max(bottom - 4, 8) }}
      />
    </View>
  )
}

/** The pick of the owner shows at once, also before the machine says it. */
const shownOf = (pick: PickView) =>
  pick.choices.find(({ value }) => value === pick.waiting)?.label ?? pick.label

const groupOf = (pick: PickView, compose: Compose) => ({
  choices: pick.choices.map(({ value, label, line }) => ({
    value,
    label,
    line: line ?? null,
    isOn: value === (pick.waiting ?? pick.value),
  })),
  onPick: (value: string) => void compose.pick(pick.option, value),
})

/** Send, or Stop while a turn runs and the field is empty. */
function SendButton({ compose }: { compose: Compose }) {
  const { isEmpty, canStop, isStopping, primary, controls } = compose
  if (isEmpty && canStop) {
    return (
      <Press
        testID="stop-thread"
        accessibilityLabel="Stop"
        accessibilityState={{ busy: isStopping }}
        disabled={isStopping}
        onPress={compose.stop}
        hitSlop={{ top: 6, bottom: 8, right: 9, left: 4 }}
        style={styles.go}
      >
        {isStopping ? (
          <Ring color={color.onPrimary} />
        ) : (
          <View style={styles.square} />
        )}
      </Press>
    )
  }
  const isOff = isEmpty || controls.off || primary === null
  return (
    <Press
      testID="send-message"
      accessibilityLabel={primary?.label ?? "Send"}
      accessibilityState={{ disabled: isOff }}
      disabled={isOff}
      onPress={() => {
        if (primary !== null) compose.submit(primary.how)
      }}
      hitSlop={{ top: 6, bottom: 8, right: 9, left: 4 }}
      style={[styles.go, isOff && styles.goOff]}
    >
      <Icon as={ArrowUp} size={18} tone={isOff ? "card" : "onPrimary"} />
    </Press>
  )
}

const styles = StyleSheet.create({
  box: {
    borderWidth: 1,
    borderColor: composerLine,
    borderRadius: radius.composer,
    borderCurve: "continuous",
    backgroundColor: color.card,
    boxShadow: "0 4px 20px rgba(0, 0, 0, 0.045)",
  },
  field: {
    paddingHorizontal: 16,
    paddingTop: 13,
    paddingBottom: 7,
    // Six lines, and then it scrolls.
    maxHeight: 6 * 22 + 20,
    color: color.fg,
    fontFamily: font.regular,
    fontSize: 16,
    lineHeight: 22,
  },
  line: { paddingHorizontal: 16, paddingBottom: 6 },
  row: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 9,
    paddingRight: 9,
    paddingBottom: 4,
  },
  space: { flex: 1 },
  pick: {
    minHeight: 40,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 7,
  },
  model: {
    minHeight: 40,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 7,
  },
  pickText: { fontFamily: font.medium, flexShrink: 1 },
  go: {
    width: 32,
    height: 32,
    marginLeft: 4,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.primary,
  },
  goOff: { backgroundColor: sendOff },
  square: {
    width: 11,
    height: 11,
    borderRadius: 2.5,
    backgroundColor: color.onPrimary,
  },
  limit: { marginTop: 6, marginHorizontal: 16 },
})
