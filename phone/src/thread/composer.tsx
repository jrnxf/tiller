// The composer of a thread: the words, the mode, the model, and one button
// that sends or stops.
import { ChevronDown } from "lucide-react-native"
import { StyleSheet, TextInput, View } from "react-native"

import { Icon } from "../ui/icon"
import { Press } from "../ui/press"
import { Ring } from "../ui/ring"
import { Text } from "../ui/text"
import { color, space } from "../ui/theme"
import {
  composer,
  composerText,
  goSlop,
  ModelPick,
  ModePick,
  roomUnder,
  SendCircle,
  useLimitText,
} from "./composer-parts"
import { PickMenu } from "./pick-menu"
import { Queue } from "./queue"

import type { ComponentRef, RefObject } from "react"

import type { MachineReads } from "../machines/client"
import type { Compose } from "./compose"

export type FieldRef = ComponentRef<typeof TextInput>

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
  const { text, error, controls, mode, model, ways, isEmpty } = compose
  const limit = useLimitText(reads, provider)
  const pick = (option: string, value: string) =>
    void compose.pick(option, value)
  const line =
    controls.off && controls.reason !== null ? controls.reason : error
  return (
    <View style={{ paddingHorizontal: space.composerX }}>
      <Queue compose={compose} />
      <View style={composer.box}>
        <TextInput
          ref={field}
          testID="message-field"
          accessibilityLabel="Message"
          placeholder={placeholder}
          placeholderTextColor={color.mutedFg}
          multiline
          value={text}
          onChangeText={compose.type}
          onFocus={compose.focus}
          style={composer.field}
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
        <View style={composer.row}>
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
              style={[composer.pick, styles.way]}
            >
              <Text look="step" tone="mutedFg" style={composer.pickText}>
                {compose.primary?.label ?? "Send"}
              </Text>
              <Icon as={ChevronDown} size={13} />
            </PickMenu>
          ) : null}
          <View style={composer.space} />
          {mode === null ? null : (
            <ModePick mode={mode} disabled={controls.off} onPick={pick} />
          )}
          {model === null ? null : (
            <ModelPick model={model} disabled={controls.off} onPick={pick} />
          )}
          <SendButton compose={compose} />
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
      <View style={{ height: roomUnder(bottom, limit) }} />
    </View>
  )
}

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
        hitSlop={goSlop}
        style={composer.go}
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
    <SendCircle
      label={primary?.label ?? "Send"}
      isOff={isOff}
      onPress={() => {
        if (primary !== null) compose.submit(primary.how)
      }}
    />
  )
}

const styles = StyleSheet.create({
  line: { paddingHorizontal: composerText, paddingBottom: 6 },
  // Its words start under the words of the message.
  way: { marginLeft: 3 },
  square: {
    width: 11,
    height: 11,
    borderRadius: 2.5,
    backgroundColor: color.onPrimary,
  },
})
