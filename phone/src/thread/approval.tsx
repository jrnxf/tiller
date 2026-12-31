// The card of an approval: the whole request, and one answer for it.
import {
  modeName,
  partsAt,
  toolNameOf,
  type OpenApprovalCard,
  type ThreadTurn,
} from "@jrnxf/tiller/chat/client"
import {
  approvalButtons,
  changesText,
  type AnswerButton as Choice,
} from "@shared/thread/approval-view"
import { stepDiff } from "@shared/thread/step-diff"
import {
  ChevronsUpDown,
  ListChecks,
  MessageSquarePlus,
  Shield,
} from "lucide-react-native"
import { useLayoutEffect, useMemo, useRef, useState } from "react"
import { Alert, StyleSheet, TextInput, View } from "react-native"

import { askMark } from "../home/guard"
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
import { DiffBox } from "./detail"
import { CodeSpans } from "./lines"
import { Markdown } from "./markdown"
import { PickMenu } from "./pick-menu"
import { ShownText } from "./shown-text"

import type { TextPart } from "@jrnxf/tiller/chat/protocol"

type Parts = readonly TextPart[] | undefined
type Fact = { label: string; value: string; raw?: boolean; parts?: Parts }

/** The command of a request, as the machine shows it, and its other words. */
function requestText({ fields = [], effect, parts }: OpenApprovalCard): {
  command: { text: string; parts?: Parts } | null
  rest: { text: string; parts?: Parts }
  facts: Fact[]
} {
  const all = fields.map((field, at): Fact => ({
    ...field,
    parts: partsAt(parts?.fields, at, fields.length),
  }))
  const field = all.find(
    ({ label, raw }) => label === "Command" && raw !== true,
  )
  const facts = all.filter((one) => one !== field)
  const given =
    field === undefined ? null : { text: field.value, parts: field.parts }
  // The pieces do not follow the lines, so an effect that holds a hidden
  // character stays in one piece.
  if (parts?.effect?.some((part) => typeof part !== "string") === true) {
    return {
      command: given,
      rest: { text: effect, parts: parts.effect },
      facts,
    }
  }
  const lines = effect.split("\n")
  const start = lines.findIndex((line) => line.startsWith("$ "))
  if (start === -1) return { command: given, rest: { text: effect }, facts }
  return {
    command: given ?? { text: lines.slice(start).join("\n").slice(2) },
    rest: { text: lines.slice(0, start).join("\n") },
    facts,
  }
}

function factsOf(
  { pullRequest, changes, toolName }: OpenApprovalCard,
  fields: readonly Fact[],
): Fact[] {
  return [
    ...(pullRequest == null
      ? []
      : [
          {
            label: "Pull request",
            value: `${pullRequest.number == null ? "" : `#${pullRequest.number} `}${pullRequest.title}`,
          },
          {
            label: toolName === "mcp__pr__merge" ? "Commit" : "Branch",
            value:
              pullRequest.base === null
                ? pullRequest.head
                : `${pullRequest.head} → ${pullRequest.base}`,
          },
        ]),
    ...(changes == null
      ? []
      : [{ label: "Changes", value: changesText(changes) }]),
    ...fields,
  ]
}

/** The texts of an edit that its diff shows, in the order of `EDIT_KEYS`. */
const EDIT_KEYS = ["file_path", "old_string", "new_string", "content"] as const
const editTexts = (input: unknown) => {
  const of = (input ?? {}) as Record<string, unknown>
  return EDIT_KEYS.map((key) => {
    const value = of[key]
    return typeof value === "string" ? value : null
  })
}

/**
 * The diff of the edit that the card asks for. Two edits can run at once, so
 * the step must hold the same texts as the request.
 */
function askedDiff(
  { toolName, input }: OpenApprovalCard,
  turn: ThreadTurn | null,
) {
  const asked = editTexts(input)
  // With no text to compare, each step of that tool would fit.
  if (asked.every((text) => text === null)) return null
  const step = turn?.steps.findLast(
    ({ step: one }) =>
      one.status === "running" &&
      one.toolName === toolName &&
      editTexts(one.input).every((text, at) => text === asked[at]),
  )
  return step === undefined ? null : stepDiff(step.step)
}

type Given = { choice: Choice; note: string }

export function ApprovalCard({
  card: asked,
  turn,
}: {
  card: OpenApprovalCard
  turn: ThreadTurn | null
}) {
  if (asked.plan !== undefined) {
    return <PlanCard card={asked} plan={asked.plan} />
  }
  return <CallCard card={asked} turn={turn} />
}

function CallCard({
  card: asked,
  turn,
}: {
  card: OpenApprovalCard
  turn: ThreadTurn | null
}) {
  const [note, setNote] = useKept<string | null>(`note:${asked.id}`, null)
  const choices = approvalButtons(asked)
  const lead = choices.find((one) => one.primary) ?? null
  const no = choices.find((one) => one.shortcut === "deny") ?? null
  const more = choices.filter((one) => one !== lead && one !== no)
  const { command, rest, facts } = requestText(asked)
  const diff = useMemo(() => askedDiff(asked, turn), [asked, turn])
  // The diff shows these texts, so no row says them again. A text that the
  // runner had to mark, such as a hidden character, is not the same here.
  const inDiff = diff === null ? [] : editTexts(asked.input)
  const commandOf = ({ choice, note: words }: Given) => ({
    type: "approval.answer" as const,
    approval: asked.id,
    answer: choice.answer,
    ...(words.trim() === "" ? {} : { note: words.trim() }),
  })
  const plain = {
    type: "approval.answer",
    approval: asked.id,
    answer: "approve",
  } as const
  const { isOut, failed, isMine, send } = useAnswer(plain, asked.seq)
  const mark = askMark(asked)
  /** What the card asks while the dialog of a lasting grant is open. */
  const now = useRef<string | null>(null)
  useLayoutEffect(() => {
    now.current = mark
    return () => {
      now.current = null
    }
  }, [mark])
  const give = (given: Given) => {
    const go = () => send(commandOf(given), isNo(asked, given.choice))
    if (kindOf(asked, given.choice) !== "allow_always") return go()
    askAlways(given.choice.label, asked.grant, () => {
      if (now.current === mark) go()
    })
  }
  const words = note ?? ""

  return (
    <CardBox asks={`${mark} ${choices.map(({ key }) => key).join()}`}>
      <View style={dimmed(isOut)}>
        <View style={card.kind}>
          <Icon as={Shield} size={14} tone="attn" />
          <Text look="label" tone="attn" style={styles.kind}>
            {`Wants to run ${toolNameOf(asked.toolName) ?? asked.toolName}`}
          </Text>
        </View>
        <Text look="body" style={[card.title, styles.question]}>
          {asked.parts?.question === undefined ? (
            <CodeSpans text={asked.question} />
          ) : (
            <ShownText
              text={asked.question}
              parts={asked.parts.question}
              size={12}
            />
          )}
        </Text>
        {diff === null ? null : (
          <View style={styles.box}>
            <DiffBox view={diff.view} />
          </View>
        )}
        {command === null ? null : (
          <View style={[styles.box, styles.command]}>
            <Text look="command" style={styles.commandText} selectable>
              <ShownText text={command.text} parts={command.parts} />
            </Text>
          </View>
        )}
        {rest.text.trim() === "" ||
        (diff !== null && rest.parts === undefined) ? null : (
          <Text look="note" tone="softFg" style={styles.rest}>
            <ShownText text={rest.text.trim()} parts={rest.parts} />
          </Text>
        )}
        {factsOf(
          asked,
          facts.filter(({ value }) => !inDiff.includes(value)),
        ).map(({ label, value, raw, parts }, at) => (
          <View key={`${at}:${label}`} style={styles.fact}>
            <Text
              look="step"
              tone="mutedFg"
              style={[styles.factLabel, raw && { fontFamily: font.mono }]}
            >
              {label}
            </Text>
            <Text look="step" style={styles.factValue}>
              <ShownText text={value} parts={parts} />
            </Text>
          </View>
        ))}
        {note === null ? null : (
          <TextInput
            autoFocus
            multiline
            editable={!isOut}
            accessibilityLabel="A note for the agent"
            placeholder="A note for the agent, with your answer"
            placeholderTextColor={color.mutedFg}
            value={note}
            onChangeText={setNote}
            style={styles.note}
          />
        )}
      </View>
      <CardError>{failed}</CardError>
      {asked.grant?.folder === undefined ? null : (
        <GrantFolder folder={asked.grant.folder} />
      )}
      <View style={card.buttons}>
        {[no, lead].map((choice) =>
          choice === null ? null : (
            <AnswerButton
              key={choice.key}
              label={choice.label}
              value={{ choice, note: words }}
              primary={choice.primary}
              busy={isMine(commandOf({ choice, note: words }))}
              disabled={isOut && !isMine(commandOf({ choice, note: words }))}
              onAnswer={give}
            >
              {choice.labelParts === undefined ? undefined : (
                <ShownText
                  text={choice.label}
                  parts={choice.labelParts}
                  size={12}
                  filled={choice.primary}
                />
              )}
            </AnswerButton>
          ),
        )}
      </View>
      <View style={[styles.more, dimmed(isOut)]}>
        <View style={styles.moreChoices}>
          {more.map((choice) => (
            <MoreChoice
              key={choice.key}
              value={{ choice, note: words }}
              disabled={isOut}
              onAnswer={give}
            />
          ))}
        </View>
        {note === null ? (
          <Press
            testID="approval-note"
            accessibilityLabel="Add a note"
            disabled={isOut}
            onPress={() => setNote("")}
            style={styles.moreRow}
          >
            <Icon as={MessageSquarePlus} size={14} tone="softFg" />
            <Text look="step" tone="softFg" style={styles.medium}>
              Note
            </Text>
          </Press>
        ) : null}
      </View>
      {asked.grant === undefined ? null : (
        <Text look="meta" tone="mutedFg" style={styles.grant}>
          {asked.grant.ends}
        </Text>
      )}
    </CardBox>
  )
}

const isNo = (asked: OpenApprovalCard, choice: Choice) =>
  choice.answer === "deny" ||
  kindOf(asked, choice)?.startsWith("reject") === true

function kindOf(
  { options = [] }: OpenApprovalCard,
  { answer }: Choice,
): string | null {
  if (typeof answer === "string") return null
  return options.find(({ id }) => id === answer.option)?.kind ?? null
}

/**
 * The folder that the command runs in. A lasting grant holds for that folder.
 * A long path loses its middle, and a press shows it whole.
 */
function GrantFolder({ folder }: { folder: string }) {
  const [isWhole, setWhole] = useState(false)
  return (
    <Press
      testID="grant-folder"
      accessibilityLabel={`Runs in ${folder}`}
      onPress={() => setWhole(!isWhole)}
      style={styles.folder}
    >
      <Text look="step" tone="mutedFg">
        Runs in
      </Text>
      <Text
        look="step"
        numberOfLines={isWhole ? undefined : 1}
        ellipsizeMode="middle"
        style={styles.folderPath}
      >
        {folder}
      </Text>
    </Press>
  )
}

/**
 * A grant that lasts asks once more. Only the machine knows how far it goes:
 * each agent has its own rule, so the words come with the request.
 */
function askAlways(
  label: string,
  grant: OpenApprovalCard["grant"],
  go: () => void,
) {
  Alert.alert(
    `${label.replace(/`([^`]*)`/g, "“$1”")}?`,
    grant === undefined
      ? "The agent decides how far this goes and when it ends."
      : [
          ...(grant.folder === undefined ? [] : [`Runs in ${grant.folder}`]),
          grant.ends,
        ].join("\n\n"),
    [
      { text: "Cancel", style: "cancel" },
      { text: "Always allow", onPress: go },
    ],
  )
}

function MoreChoice({
  value,
  disabled,
  onAnswer,
}: {
  value: Given
  disabled: boolean
  onAnswer: (value: Given) => void
}) {
  const { still } = useThreadParts()
  const press = useGuarded(still, value, onAnswer)
  return (
    <Press
      testID="allow-always"
      accessibilityLabel={value.choice.label.replaceAll("`", "")}
      disabled={disabled}
      style={styles.moreRow}
      {...press}
    >
      <Text look="step" tone="softFg" style={styles.medium}>
        {value.choice.labelParts === undefined ? (
          <CodeSpans text={value.choice.label} />
        ) : (
          <ShownText
            text={value.choice.label}
            parts={value.choice.labelParts}
          />
        )}
      </Text>
    </Press>
  )
}

/** The agent finished a plan: build it in a mode, or go on with the plan. */
function PlanCard({
  card: asked,
  plan,
}: {
  card: OpenApprovalCard
  plan: NonNullable<OpenApprovalCard["plan"]>
}) {
  const { id, seq } = asked
  const [picked, setPicked] = useKept<string | null>(`build:${id}`, null)
  const build = plan.builds.find((one) => one.id === picked) ?? plan.builds[0]
  const commandOf = (option: string) =>
    ({ type: "approval.answer", approval: id, answer: { option } }) as const
  const { isOut, failed, isMine, send } = useAnswer(
    commandOf(plan.keep.id),
    seq,
  )
  return (
    <CardBox asks={`${askMark(asked)}`}>
      <View style={dimmed(isOut)}>
        <View style={card.kind}>
          <Icon as={ListChecks} size={14} tone="fg" />
          <Text look="label" style={styles.kind}>
            The plan is ready
          </Text>
        </View>
        <View style={styles.plan}>
          <Markdown text={plan.text} />
        </View>
        {build === undefined ? null : (
          <View style={styles.mode}>
            <Text look="note" tone="mutedFg" style={styles.modeLabel}>
              Build in the mode
            </Text>
            <PickMenu
              id="plan-mode"
              title="Build in the mode"
              label={`Build in the mode ${modeName(build.mode)}`}
              disabled={isOut || plan.builds.length < 2}
              groups={[
                {
                  choices: plan.builds.map((one) => ({
                    value: one.id,
                    label: modeName(one.mode),
                    isOn: one.id === build.id,
                  })),
                  onPick: setPicked,
                },
              ]}
            >
              <View style={styles.modeValue}>
                <Text look="note" style={styles.medium}>
                  {modeName(build.mode)}
                </Text>
                {plan.builds.length < 2 ? null : (
                  <Icon as={ChevronsUpDown} size={13} />
                )}
              </View>
            </PickMenu>
          </View>
        )}
      </View>
      <CardError>{failed}</CardError>
      <View style={card.buttons}>
        <AnswerButton
          label={plan.keep.label}
          value={plan.keep.id}
          busy={isMine(commandOf(plan.keep.id))}
          disabled={isOut && !isMine(commandOf(plan.keep.id))}
          onAnswer={(option) => send(commandOf(option), true)}
        />
        {build === undefined ? null : (
          <AnswerButton
            label="Build it"
            primary
            value={build.id}
            busy={isMine(commandOf(build.id))}
            disabled={isOut && !isMine(commandOf(build.id))}
            onAnswer={(option) => send(commandOf(option))}
          />
        )}
      </View>
    </CardBox>
  )
}

const styles = StyleSheet.create({
  kind: { fontSize: 13, lineHeight: 18 },
  question: { fontFamily: font.medium },
  box: { marginTop: 10 },
  command: {
    borderRadius: radius.code,
    borderCurve: "continuous",
    backgroundColor: color.fill,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  commandText: { fontSize: 14, lineHeight: 20 },
  rest: { marginTop: 8 },
  fact: { flexDirection: "row", gap: 10, marginTop: 6 },
  factLabel: { width: 88 },
  factValue: { flex: 1 },
  note: {
    marginTop: 10,
    minHeight: 44,
    maxHeight: 120,
    paddingHorizontal: 12,
    paddingVertical: 11,
    borderWidth: 1,
    borderColor: color.borderStrong,
    borderRadius: radius.code,
    borderCurve: "continuous",
    color: color.fg,
    fontFamily: font.regular,
    fontSize: 16,
  },
  more: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginTop: 4,
    marginBottom: -8,
  },
  moreChoices: { flex: 1 },
  moreRow: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 6,
  },
  medium: { fontFamily: font.medium },
  folder: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 4,
    marginBottom: -8,
  },
  folderPath: { flex: 1, fontFamily: font.mono },
  grant: { marginTop: 8 },
  plan: { marginTop: 8, marginBottom: 4 },
  mode: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 44,
    marginTop: 4,
    marginBottom: -8,
    borderTopWidth: 1,
    borderTopColor: color.border,
  },
  modeLabel: { flex: 1 },
  modeValue: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
})
