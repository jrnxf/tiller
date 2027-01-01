import { WifiOff } from "lucide-react-native"
// What an approval card and a question card share: the box, the one answer,
// and the buttons that give it.
import {
  createContext,
  use,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react"
import { StyleSheet, View } from "react-native"
import Animated, {
  Easing,
  FadeIn,
  Keyframe,
  ReduceMotion,
} from "react-native-reanimated"

import { answers } from "../home"
import { askedKey, choiceOf, type AnswerCommand } from "../home/answers"
import { machines } from "../machines"
import { Button } from "../ui/button"
import { Icon } from "../ui/icon"
import { Text } from "../ui/text"
import { color, motion, radius, space } from "../ui/theme"
import { useThreadParts, type Still } from "./context"

import type { CommandId } from "../commands"

const leave = new Keyframe({
  from: { opacity: 1, transform: [{ scale: 1 }] },
  to: {
    opacity: 0,
    transform: [{ scale: motion.cardLeave.scale }],
    easing: Easing.bezier(...motion.easeOut),
  },
})
  .duration(motion.cardLeave.ms)
  .reduceMotion(ReduceMotion.System)

/**
 * The one answer of a card. `since`: the `seq` of an approval, or when the
 * thread began to wait.
 */
export function useAnswer(request: AnswerCommand, since: number) {
  const { machine, thread } = useThreadParts()
  const key = askedKey({ machine, thread, since, command: request })
  const state = useSyncExternalStore(answers.subscribe, () => answers.of(key))
  const isOut = state !== null && state.state !== "failed"
  return {
    isOut,
    /** Why the last answer did not arrive. */
    failed: state?.state === "failed" ? state.words : null,
    isMine: (command: AnswerCommand) =>
      isOut && state.choice === choiceOf(command),
    send(command: AnswerCommand, denies = false) {
      const fetch = machines
        .open()
        .find((one) => one.key === machine.key)?.fetch
      if (fetch === undefined) return
      answers.send({ machine, thread, since, command, denies }, fetch)
    },
  }
}

/** What the card around a button asks now. */
const Asks = createContext("")

/** `asks`: what the card asks and offers. A change of it closes the guard. */
export function CardBox({
  asks,
  children,
}: {
  asks: string
  children: ReactNode
}) {
  const { still } = useThreadParts()
  useLayoutEffect(() => still.moved(asks), [still, asks])
  return (
    <Animated.View
      exiting={leave}
      onLayout={() => still.moved()}
      style={styles.card}
    >
      <Asks value={asks}>{children}</Asks>
    </Animated.View>
  )
}

/** The parts next to the pressed button go back while its answer is out. */
export const dimmed = (isOut: boolean) => (isOut ? styles.dimmed : null)

export function CardError({ children }: { children: string | null }) {
  if (children === null) return null
  return (
    <Animated.View
      entering={FadeIn.duration(200)}
      style={styles.error}
      accessibilityRole="alert"
    >
      <View style={styles.errorIcon}>
        <Icon as={WifiOff} size={14} tone="fail" />
      </View>
      <Text look="note" tone="fail" style={styles.errorText}>
        {children}
      </Text>
    </Animated.View>
  )
}

/**
 * The handlers of a press that answers for the owner. The start of the touch
 * decides: the card must stand still by then, and what the button said then is
 * what goes out. At the end the card must still ask the same, because an
 * approval can take another command under the same id.
 */
export function useGuarded<T>(
  still: Still,
  value: T,
  give: (value: T) => void,
) {
  /** `undefined`: no touch, as with VoiceOver, which finds the button itself. */
  const touched = useRef<{ value: T; asks: string } | null | undefined>(
    undefined,
  )
  const asks = use(Asks)
  const end = useRef<ReturnType<typeof setTimeout>>(undefined)
  return {
    onPressIn() {
      clearTimeout(end.current)
      touched.current = still.isOpen() ? { value, asks } : null
    },
    // The press can come right after this.
    onPressOut() {
      end.current = setTimeout(() => {
        touched.current = undefined
      }, 0)
    },
    onPress() {
      const at = touched.current
      touched.current = undefined
      if (at === undefined) {
        if (still.isOpen()) give(value)
      } else if (at !== null && at.asks === asks) {
        give(at.value)
      }
    },
  }
}

export function AnswerButton<T>({
  id = "answer-thread",
  label,
  children,
  value,
  primary = false,
  busy = false,
  disabled = false,
  onAnswer,
}: {
  id?: CommandId
  label: string
  /** The label with marks in it, in place of the plain one. */
  children?: ReactNode
  value: T
  primary?: boolean
  busy?: boolean
  disabled?: boolean
  onAnswer: (value: T) => void
}) {
  const { still } = useThreadParts()
  const press = useGuarded(still, value, onAnswer)
  return (
    <Button
      id={id}
      label={label}
      look={primary ? "primary" : "outline"}
      card
      busy={busy}
      disabled={disabled}
      {...press}
    >
      {children}
    </Button>
  )
}

export const styles = StyleSheet.create({
  card: {
    padding: 14,
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: radius.card,
    borderCurve: "continuous",
    backgroundColor: color.card,
    boxShadow: "0 1px 2px rgba(0, 0, 0, 0.04)",
  },
  dimmed: { opacity: 0.5 },
  kind: { flexDirection: "row", alignItems: "center", gap: 7 },
  title: { marginTop: 6 },
  buttons: { flexDirection: "row", gap: space.buttonGap, marginTop: 12 },
  error: { flexDirection: "row", gap: 7, marginTop: 12 },
  errorIcon: { marginTop: 3 },
  errorText: { flex: 1 },
})
