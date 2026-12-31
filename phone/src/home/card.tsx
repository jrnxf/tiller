import {
  bandOf,
  listCommand,
  phoneCardActions,
  phoneCardKind,
  titleOf,
  type ListCommand,
  type PhoneCardKind,
} from "@jrnxf/tiller/chat/client"
import { approvalFit } from "@shared/notify/approval-fit"
import {
  CircleQuestionMark,
  CircleX,
  Clock,
  Shield,
  WifiOff,
} from "lucide-react-native"
import { memo, useLayoutEffect, useRef, useSyncExternalStore } from "react"
import { StyleSheet, useWindowDimensions, View } from "react-native"

import { machines } from "../machines"
import { Button } from "../ui/button"
import { Icon } from "../ui/icon"
import { PressRow } from "../ui/press"
import { Text } from "../ui/text"
import { color, space } from "../ui/theme"
import { askedKey, choiceOf, type AnswerState } from "./answers"
import { cardBox } from "./boxes"
import { useSlowNow } from "./clock"
import { answers } from "./index"
import { CardAge, MetaLine } from "./meta"
import { useStage } from "./stage"
import { ThreadMenu } from "./thread-menu"

import type { LucideIcon } from "lucide-react-native"

import type { ThreadItem } from "./rows"

const icons: Record<PhoneCardKind, LucideIcon> = {
  Approval: Shield,
  Question: CircleQuestionMark,
  "Check failed": CircleX,
  Failed: CircleX,
  Waits: Clock,
}

type Answer = { label: string; primary: boolean; command: ListCommand }

type CardView = {
  kind: PhoneCardKind
  title: string
  /** The whole command of an approval. Only then Approve is here. */
  command: string | null
  note: string | null
  answers: Answer[]
  hasOpen: boolean
}

function viewOf(item: ThreadItem, now: number): CardView {
  const { machine, openCard, seenSeq, thread } = item
  const { summary } = thread
  const { owner } = bandOf({ summary, seenSeq, openCard, now })
  const fit =
    owner.case === "approval" && openCard?.kind === "approval"
      ? approvalFit(openCard, summary)
      : null
  const questions =
    openCard?.kind === "question" ? openCard.questions.length : 0
  const given =
    machine.isOff || (owner.case === "approval" && fit?.fits !== true)
      ? []
      : phoneCardActions(owner).flatMap((action): Answer[] => {
          const command = listCommand(action)
          return command === null
            ? []
            : [{ label: action.label, primary: action.primary, command }]
        })
  const saysOff = machine.isOff && !machine.isEachOff
  return {
    kind: phoneCardKind(owner),
    title: owner.case === "question" ? owner.text : titleOf(summary),
    command: fit?.fits === true && !saysOff ? fit.text : null,
    note: saysOff
      ? machine.offWords
      : fit?.fits === false
        ? fit.text
        : questions > 1
          ? `${questions} questions`
          : null,
    answers: given,
    hasOpen: given.length === 0 || owner.case !== "question",
  }
}

const noAnswer = () => null

export const ThreadCard = memo(function ThreadCard({
  item,
  onOpen,
}: {
  item: ThreadItem
  onOpen: (item: ThreadItem) => void
}) {
  const view = viewOf(item, useSlowNow(30_000))
  const { fontScale } = useWindowDimensions()
  const { machine, thread } = item
  const stage = useStage()
  const open = () => {
    if (!stage.closeSwiped()) onOpen(item)
  }
  // A machine that comes back puts Approve where Open was.
  const { guard } = stage
  const choices = view.answers.map(({ command }) => choiceOf(command)).join()
  useLayoutEffect(
    () => guard.offers(item.key, choices),
    [guard, item.key, choices],
  )
  const [first] = view.answers
  const asked = (command: ListCommand) => ({
    machine,
    thread: thread.summary.id,
    since: thread.summary.stateSince ?? thread.summary.seq,
    command,
  })
  // Each answer of a card is about the same request.
  const key = first === undefined ? null : askedKey(asked(first.command))
  const state = useSyncExternalStore(
    answers.subscribe,
    key === null ? noAnswer : () => answers.of(key),
  )

  function send(command: ListCommand) {
    const fetch = machines.open().find((one) => one.key === machine.key)?.fetch
    if (fetch !== undefined) answers.send(asked(command), fetch)
  }

  return (
    <ThreadMenu item={item}>
      {(arm) => (
        <PressRow
          accessible={false}
          accessibilityRole="none"
          onPress={open}
          onPressIn={arm}
          style={[cardBox, styles.card]}
        >
          <View
            accessible
            accessibilityRole="button"
            accessibilityLabel={[
              view.kind,
              view.title,
              machine.name,
              view.command,
              view.note,
            ]
              .filter(Boolean)
              .join(". ")}
            accessibilityHint="Opens the thread"
            onAccessibilityTap={open}
          >
            <MetaLine
              machine={machine}
              thread={thread}
              start={
                <>
                  <Icon as={icons[view.kind]} size={14} tone="attn" />
                  <Text look="label" tone="attn">
                    {view.kind}
                  </Text>
                </>
              }
              end={<CardAge thread={thread} />}
            />
            <Text
              look="cardTitle"
              tone={machine.isOff ? "softFg" : "fg"}
              numberOfLines={fontScale > 1.35 ? 3 : 2}
              style={styles.title}
            >
              {view.title}
            </Text>
            {view.command === null ? null : (
              <View style={styles.command}>
                <Text look="command">{view.command}</Text>
              </View>
            )}
            {view.note === null ? null : (
              <Text look="note" tone="mutedFg" style={styles.note}>
                {view.note}
              </Text>
            )}
          </View>
          {state?.state === "failed" ? (
            <View style={styles.error} accessibilityRole="alert">
              <View style={styles.errorIcon}>
                <Icon as={WifiOff} size={14} tone="fail" />
              </View>
              <Text look="note" tone="fail" style={styles.errorText}>
                {state.words}
              </Text>
            </View>
          ) : null}
          {/* It takes a touch that a busy button does not. Without it, the second
              tap of a double tap opens the thread. */}
          <View onStartShouldSetResponder={() => true} style={styles.buttons}>
            {view.answers.map((answer) => (
              <AnswerButton
                key={choiceOf(answer.command)}
                cardKey={item.key}
                answer={answer}
                state={state}
                onAnswer={send}
              />
            ))}
            {view.hasOpen ? (
              <Button id="open-thread" label="Open" onPress={open} />
            ) : null}
          </View>
        </PressRow>
      )}
    </ThreadMenu>
  )
})

/**
 * A button that answers for the owner. The start of the touch decides: the
 * card must stand still by then, and what it asked then is what goes out.
 */
function AnswerButton({
  cardKey,
  answer: { label, primary, command },
  state,
  onAnswer,
}: {
  cardKey: string
  answer: Answer
  state: AnswerState | null
  onAnswer: (command: ListCommand) => void
}) {
  const { guard } = useStage()
  /** `undefined`: no touch, as with VoiceOver, which finds the button itself. */
  const touched = useRef<ListCommand | null | undefined>(undefined)
  const end = useRef<ReturnType<typeof setTimeout>>(undefined)
  const isOut = state !== null && state.state !== "failed"
  const isMine = isOut && state.choice === choiceOf(command)
  return (
    <Button
      id="answer-thread"
      label={label}
      look={primary ? "primary" : "outline"}
      minWidth={primary ? 92 : undefined}
      busy={isMine}
      disabled={isOut && !isMine}
      onPressIn={() => {
        clearTimeout(end.current)
        touched.current = guard.isOpen(cardKey) ? command : null
      }}
      // The press can come right after this.
      onPressOut={() => {
        end.current = setTimeout(() => {
          touched.current = undefined
        }, 0)
      }}
      onPress={() => {
        const at = touched.current
        touched.current = undefined
        const given =
          at === undefined && guard.isOpen(cardKey) ? command : (at ?? null)
        if (given !== null) onAnswer(given)
      }}
    />
  )
}

const styles = StyleSheet.create({
  card: { overflow: "hidden" },
  title: { marginTop: 3 },
  command: {
    marginTop: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 8,
    borderCurve: "continuous",
    backgroundColor: color.fill,
  },
  note: { marginTop: 4 },
  error: { flexDirection: "row", gap: 7, marginTop: 10 },
  errorIcon: { marginTop: 3 },
  errorText: { flex: 1 },
  buttons: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: space.buttonGap,
    marginTop: 10,
  },
})
