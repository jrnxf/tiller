// The card of a question: the options of the agent, or the words of the owner.
import {
  answerFieldNumber,
  answerOf,
  draftText,
  EMPTY_DRAFT,
  pickOption,
  questionReplyOf,
  typeAnswer,
  type OpenQuestionCard,
  type QuestionDraft,
} from "@jrnxf/tiller/chat/client"
import { plainTitle, type QuestionItem } from "@jrnxf/tiller/chat/protocol"
import { tabLabel } from "@shared/thread/question-tab"
import { Check, CircleHelp } from "lucide-react-native"
import { useEffect, useEffectEvent, useState } from "react"
import { StyleSheet, TextInput, View } from "react-native"

import { STILL_MS } from "../home/guard"
import { haptic } from "../ui/haptics"
import { Icon } from "../ui/icon"
import { Press } from "../ui/press"
import { font, Text } from "../ui/text"
import { color, radius } from "../ui/theme"
import {
  AnswerButton,
  CardBox,
  CardError,
  dimmed,
  styles as card,
  useAnswer,
  useGuarded,
} from "./card"
import { useKept, useThreadParts } from "./context"

type Answer = NonNullable<ReturnType<typeof answerOf>>

export function QuestionCard({
  card: { id, questions },
  since,
}: {
  card: OpenQuestionCard
  since: number
}) {
  const { asking } = useThreadParts()
  const [drafts, setDrafts] = useKept<readonly QuestionDraft[]>(
    `question:${id}`,
    questions.map(() => EMPTY_DRAFT),
  )
  const [tab, setTab] = useKept(`question-tab:${id}`, 0)
  const commandOf = (answer: Answer | "skip") => ({
    type: "question.answer" as const,
    question: id,
    answer,
  })
  const { isOut, failed, isMine, send } = useAnswer(commandOf("skip"), since)
  const isMany = questions.length > 1
  const item = questions[tab]
  const draft = drafts[tab] ?? EMPTY_DRAFT
  const answer = answerOf(drafts)

  /** Puts the answer in, and goes to the next question that has none. */
  const put = (next: QuestionDraft) => {
    const all = drafts.map((one, at) => (at === tab ? next : one))
    setDrafts(all)
    return all
  }
  const goOn = (all: readonly QuestionDraft[]) => {
    const order = all.map((_, at) => (tab + 1 + at) % all.length)
    const open = order.find(
      (at) => questionReplyOf(all[at] ?? EMPTY_DRAFT) === null,
    )
    if (open !== undefined) setTab(open)
  }
  const give = (value: Answer | "skip") =>
    send(commandOf(value), value === "skip")

  const pick = (label: string) => {
    if (item === undefined) return
    const all = put(pickOption(item, draft, label))
    if (item.multiSelect) return haptic("pick")
    const only = isMany ? null : answerOf(all)
    if (only !== null) return give(only)
    haptic("pick")
    goOn(all)
  }

  // The words of the composer answer the question that shows. Words that went
  // out as the card came were for the agent, so they stay in the field.
  const [shownAt] = useState(() => Date.now())
  const say = useEffectEvent((text: string) => {
    if (isOut || Date.now() - shownAt < STILL_MS) return false
    const all = put(typeAnswer(draft, text))
    const whole = answerOf(all)
    if (whole !== null) give(whole)
    else goOn(all)
    return true
  })
  useEffect(() => asking.listen((text) => say(text)), [asking])

  if (item === undefined) return null
  // One choice of one question goes with the touch of it.
  const isAtOnce = !isMany && !item.multiSelect && draft.text.trim() === ""
  return (
    <CardBox asks={`${id} ${tab}`}>
      <View style={dimmed(isOut)}>
        <View style={card.kind}>
          <Icon as={CircleHelp} size={14} tone="attn" />
          <Text look="label" tone="attn" style={styles.kind}>
            Question
          </Text>
          {isMany ? (
            <Text look="age" tone="mutedFg">
              {`${tab + 1} of ${questions.length}`}
            </Text>
          ) : null}
        </View>
        <Text look="body" style={[card.title, styles.question]}>
          {plainTitle(item.question)}
          {item.multiSelect ? (
            <Text look="body" tone="mutedFg">
              {" Pick any."}
            </Text>
          ) : null}
        </Text>
        {isMany ? (
          <View style={styles.tabs} accessibilityRole="tablist">
            {questions.map((one, at) => {
              const isOn = at === tab
              const isDone = draftText(drafts[at] ?? EMPTY_DRAFT) !== null
              const label = tabLabel(one.header, at)
              return (
                <Press
                  // The questions of a card stay as they are.
                  key={`${at}`}
                  testID="question-tab"
                  accessibilityRole="tab"
                  accessibilityLabel={isDone ? `${label}, answered` : label}
                  accessibilityState={{ selected: isOn }}
                  disabled={isOut}
                  hitSlop={{ top: 8, bottom: 8 }}
                  onPress={() => setTab(at)}
                  style={[styles.tab, isOn && styles.tabOn]}
                >
                  {isDone && !isOn ? (
                    <Icon as={Check} size={12} tone="pass" />
                  ) : null}
                  <Text
                    look="step"
                    tone={isOn ? "fg" : "mutedFg"}
                    style={isOn ? styles.medium : null}
                  >
                    {label}
                  </Text>
                </Press>
              )
            })}
          </View>
        ) : null}
        <View style={styles.options}>
          {item.options.map((option, at) => (
            <Option
              key={option.label}
              number={at + 1}
              option={option}
              isOn={draft.labels.includes(option.label)}
              isMany={item.multiSelect === true}
              disabled={isOut}
              onPick={pick}
            />
          ))}
          <OwnAnswer
            key={tab}
            number={answerFieldNumber(item)}
            text={draft.text}
            disabled={isOut}
            onType={(text) => put(typeAnswer(draft, text))}
          />
        </View>
      </View>
      <CardError>{failed}</CardError>
      <View style={card.buttons}>
        <AnswerButton
          id="skip-question"
          label="Skip"
          value={"skip" as const}
          busy={isMine(commandOf("skip"))}
          disabled={isOut && !isMine(commandOf("skip"))}
          onAnswer={give}
        />
        {isMany && answer === null ? (
          <AnswerButton
            id="question-next"
            label="Next"
            primary
            value={null}
            disabled={isOut}
            onAnswer={() => {
              if (tab + 1 < questions.length) setTab(tab + 1)
              else goOn(drafts)
            }}
          />
        ) : isAtOnce && !isOut ? null : (
          <AnswerButton
            label={isMany ? "Send answers" : "Send answer"}
            primary
            value={answer}
            busy={answer !== null && isMine(commandOf(answer))}
            disabled={answer === null || (isOut && !isMine(commandOf(answer)))}
            onAnswer={(value) => {
              if (value !== null) give(value)
            }}
          />
        )}
      </View>
    </CardBox>
  )
}

function Option({
  number,
  option: { label, description },
  isOn,
  isMany,
  disabled,
  onPick,
}: {
  number: number
  option: QuestionItem["options"][number]
  isOn: boolean
  isMany: boolean
  disabled: boolean
  onPick: (label: string) => void
}) {
  const { still } = useThreadParts()
  const press = useGuarded(still, label, onPick)
  // The answer keeps the label as the agent wrote it.
  const name = plainTitle(label) ?? label
  const line = plainTitle(description) ?? ""
  return (
    <Press
      testID="question-choice"
      accessibilityRole={isMany ? "checkbox" : "radio"}
      accessibilityLabel={line === "" ? name : `${name}. ${line}`}
      accessibilityState={{ checked: isOn, disabled }}
      disabled={disabled}
      style={[styles.option, isOn && styles.optionOn]}
      {...press}
    >
      <Text look="step" tone="mutedFg" style={styles.number}>
        {number}
      </Text>
      <View style={styles.words}>
        <Text look="note" style={styles.medium}>
          {name}
        </Text>
        {line === "" ? null : (
          <Text look="step" tone="mutedFg">
            {line}
          </Text>
        )}
      </View>
    </Press>
  )
}

/** The last row takes the words of the owner. */
function OwnAnswer({
  number,
  text,
  disabled,
  onType,
}: {
  number: number | null
  text: string
  disabled: boolean
  onType: (text: string) => void
}) {
  const [isFocused, setFocused] = useState(false)
  return (
    <View
      style={[
        styles.option,
        styles.own,
        (isFocused || text.trim() !== "") && styles.optionOn,
      ]}
    >
      {number === null ? null : (
        <Text
          look="step"
          tone="mutedFg"
          style={[styles.number, styles.ownNumber]}
        >
          {number}
        </Text>
      )}
      <TextInput
        testID="question-own-answer"
        accessibilityLabel="Your own answer"
        placeholder={number === null ? "Your answer" : "Something else"}
        placeholderTextColor={color.mutedFg}
        multiline
        editable={!disabled}
        value={text}
        onChangeText={onType}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={styles.field}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  kind: { flex: 1, fontSize: 13, lineHeight: 18 },
  question: { fontFamily: font.medium },
  tabs: { flexDirection: "row", flexWrap: "wrap", gap: 4, marginTop: 8 },
  tab: {
    minHeight: 28,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    borderRadius: 8,
    borderCurve: "continuous",
  },
  tabOn: { backgroundColor: color.fill },
  options: { gap: 8, marginTop: 12 },
  option: {
    minHeight: 44,
    flexDirection: "row",
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 11,
    borderRadius: radius.code,
    borderCurve: "continuous",
    // A shadow draws the line, so a thicker one moves no word.
    boxShadow: [
      {
        inset: true,
        offsetX: 0,
        offsetY: 0,
        spreadDistance: 1,
        color: color.border,
      },
    ],
  },
  optionOn: {
    boxShadow: [
      {
        inset: true,
        offsetX: 0,
        offsetY: 0,
        spreadDistance: 1.5,
        color: color.fg,
      },
    ],
  },
  own: { paddingVertical: 0 },
  number: { width: 9, paddingTop: 1 },
  ownNumber: { paddingTop: 12 },
  words: { flex: 1 },
  field: {
    flex: 1,
    paddingTop: 11,
    paddingBottom: 11,
    color: color.fg,
    fontFamily: font.regular,
    // Under 16 the system does not zoom here, as a web page would.
    fontSize: 14,
    lineHeight: 20,
  },
  medium: { fontFamily: font.medium },
})
