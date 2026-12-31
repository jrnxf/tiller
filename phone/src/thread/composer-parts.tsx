// What the composer of a thread and the one of a new thread share: the box, the
// picks, the button and the line of the plan.
import { limitLine } from "@shared/limits/limits-view"
import { ArrowUp, Shield } from "lucide-react-native"
import { useEffect, useState } from "react"
import { StyleSheet } from "react-native"

import { useClockValue } from "../home/clock"
import { Icon } from "../ui/icon"
import { Press } from "../ui/press"
import { Ring } from "../ui/ring"
import { font, Text } from "../ui/text"
import { color, radius, TOUCH } from "../ui/theme"
import { PickMenu } from "./pick-menu"
import { composerLine, sendOff } from "./tints"

import type { PickView } from "@jrnxf/tiller/chat/client"
import type { PlanLimits } from "@jrnxf/tiller/chat/protocol"

import type { MachineReads } from "../machines/client"

/** The runner keeps the limits in memory, so a read is cheap. */
const LIMITS_EACH_MS = 60_000

function useLimits(reads: MachineReads | null): readonly PlanLimits[] {
  const [limits, setLimits] = useState<{
    of: MachineReads
    all: readonly PlanLimits[]
  } | null>(null)
  useEffect(() => {
    if (reads === null) return
    let isOn = true
    const read = () =>
      reads.limits().then(
        (all) => {
          if (isOn) setLimits({ of: reads, all })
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
  return limits !== null && limits.of === reads ? limits.all : []
}

/** What is left of the plan, when it is little. */
export function useLimitText(
  reads: MachineReads | null,
  provider: string | null,
): string | null {
  const limits = useLimits(reads)
  return useClockValue((now) =>
    provider === null ? null : (limitLine(limits, provider, now)?.text ?? null),
  )
}

/** The pick of the owner shows at once, also before the machine says it. */
const shownOf = (pick: PickView) =>
  pick.choices.find(({ value }) => value === pick.waiting)?.label ?? pick.label

type OnPick = (option: string, value: string) => void

const groupOf = (pick: PickView, onPick: OnPick) => ({
  choices: pick.choices.map(({ value, label, line }) => ({
    value,
    label,
    line: line ?? null,
    isOn: value === (pick.waiting ?? pick.value),
  })),
  onPick: (value: string) => onPick(pick.option, value),
})

export function ModePick({
  mode,
  disabled,
  onPick,
}: {
  mode: PickView
  disabled: boolean
  onPick: OnPick
}) {
  return (
    <PickMenu
      id="pick-mode"
      title="Mode"
      label={`Mode ${shownOf(mode)}`}
      disabled={disabled}
      groups={[groupOf(mode, onPick)]}
      style={composer.pick}
    >
      <Icon as={Shield} size={14} />
      <PickText>{shownOf(mode)}</PickText>
    </PickMenu>
  )
}

export function ModelPick({
  model,
  disabled,
  onPick,
}: {
  model: PickView
  disabled: boolean
  onPick: OnPick
}) {
  return (
    <PickMenu
      id="pick-model"
      title="Model"
      label={`Model ${shownOf(model)}`}
      disabled={disabled}
      groups={[
        groupOf(model, onPick),
        ...(model.effort === undefined
          ? []
          : [{ title: "Effort", ...groupOf(model.effort, onPick) }]),
      ]}
      // A long name gives way, so Send stays where it is.
      style={composer.model}
    >
      <PickText>{shownOf(model)}</PickText>
    </PickMenu>
  )
}

export function PickText({ children }: { children: string }) {
  return (
    <Text
      look="step"
      tone="mutedFg"
      numberOfLines={1}
      style={composer.pickText}
    >
      {children}
    </Text>
  )
}

export function SendCircle({
  label,
  isOff,
  isBusy = false,
  onPress,
}: {
  label: string
  isOff: boolean
  isBusy?: boolean
  /** Reads the words from the store: they can be newer than the last draw. */
  onPress: () => void
}) {
  return (
    <Press
      testID="send-message"
      accessibilityLabel={label}
      accessibilityState={{ disabled: isOff || isBusy, busy: isBusy }}
      disabled={isOff || isBusy}
      // iOS corrects the last word right after the press. The message takes the
      // corrected word, as in Messages.
      onPress={() => setTimeout(onPress, 0)}
      hitSlop={goSlop}
      style={[composer.go, isOff && composer.goOff]}
    >
      {isBusy ? (
        <Ring color={color.onPrimary} />
      ) : (
        <Icon as={ArrowUp} size={18} tone={isOff ? "card" : "onPrimary"} />
      )}
    </Press>
  )
}

/** From the line of the box to its words. */
export const composerText = 17

/** A pick takes a touch over its row too, and the row stays low. */
const touch = { minHeight: TOUCH, marginVertical: -6 }

/** The room under the box, and under the line of the plan. */
export const roomUnder = (bottom: number, limit: string | null) =>
  limit === null ? bottom : Math.max(bottom - 2, 8)

/** The circle takes a touch in 44 by 44, and stays in the box. */
export const goSlop = { top: 5, bottom: 7, right: 8, left: 4 }

export const composer = StyleSheet.create({
  box: {
    borderWidth: 1,
    borderColor: composerLine,
    borderRadius: radius.composer,
    borderCurve: "continuous",
    backgroundColor: color.card,
    boxShadow: "0 4px 20px rgba(0, 0, 0, 0.045)",
  },
  field: {
    paddingHorizontal: composerText,
    paddingTop: 13,
    paddingBottom: 8,
    // Six lines, and then it scrolls.
    maxHeight: 6 * 22 + 21,
    color: color.fg,
    fontFamily: font.regular,
    fontSize: 16,
    lineHeight: 22,
  },
  row: {
    minHeight: 39,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 7,
    paddingBottom: 7,
  },
  space: { flex: 1 },
  pick: {
    ...touch,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 7,
  },
  model: {
    ...touch,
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
  limit: { marginTop: 4, marginHorizontal: composerText + 1 },
})
