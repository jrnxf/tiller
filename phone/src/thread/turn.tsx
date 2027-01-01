// One turn of a thread, in the order of the web app (thread-turn.tsx): the
// message of the owner, the fold of the steps, the answer, the step that runs
// and the lines at its end.
import {
  clockTime,
  type AnsweredQuestion,
  type AutomationReceipt,
  type PullRequestLine,
  type ThreadItem,
  type ThreadTurn,
} from "@jrnxf/tiller/chat/client"
import { plainTitle } from "@jrnxf/tiller/chat/protocol"
import { reminderTime } from "@shared/thread/reminder-time"
import { answerText, stoppedMessage } from "@shared/thread/turn-words"
import {
  Bell,
  CalendarClock,
  GitPullRequest,
  MessageCircleQuestionMark,
  RotateCw,
  SquareTerminal,
  X,
} from "lucide-react-native"
import { Fragment, memo, useState, type ReactNode } from "react"
import { StyleSheet, View } from "react-native"

import { useClockValue } from "../home/clock"
import { Button } from "../ui/button"
import { ErrorLine } from "../ui/error-line"
import { FirstLine, Icon } from "../ui/icon"
import { Press } from "../ui/press"
import { font, Text } from "../ui/text"
import { color, radius, space } from "../ui/theme"
import { useAnswer } from "./card"
import { ChildChatCard, ChildStepRow, NoticeRow } from "./child"
import { useKept, useThreadParts } from "./context"
import { QuietLine, SystemLine } from "./lines"
import { openLink } from "./links"
import { LiveStep, useLiveRow } from "./live-row"
import { Markdown } from "./markdown"
import { Foot, OwnerMessage, ShownFiles } from "./message"
import {
  earlierWords,
  EarlierSteps,
  Fold,
  StepRow,
  StepsInOrder,
} from "./steps"
import { LiveSubagents, useSubagentRows } from "./subagents"

type Message = ThreadTurn["messages"][number]

/** What came at one place: files, messages of the owner, clears and the answers of cards. */
function Between({
  turn,
  shown,
  steers,
  answers,
  clears,
  editable,
}: {
  turn: string
  shown: ThreadTurn["shown"]
  steers: ThreadTurn["steers"]
  answers: ThreadTurn["answers"]
  clears: ThreadTurn["clears"]
  editable: Message | null
}) {
  if (shown.length + steers.length + answers.length + clears.length === 0) {
    return null
  }
  const rows: { place: number; row: ReactNode }[] = [
    ...steers.map((steer) => ({
      place: steer.place,
      row: (
        <OwnerMessage
          key={steer.id}
          message={steer.message}
          at={steer.at}
          isEditable={steer.message === editable}
          isWaiting={steer.waiting}
        />
      ),
    })),
    ...answers.map(({ place, row }) => ({
      place,
      row:
        row.kind === "question" ? (
          <AnsweredCard
            key={place}
            keepAs={`answered:${turn}:${place}`}
            card={row}
          />
        ) : (
          <SystemLine
            key={place}
            keepAs={`answer:${turn}:${place}`}
            line={row}
          />
        ),
    })),
    ...clears.map(({ place, at }) => ({
      place,
      row: (
        <Text key={place} look="meta" tone="mutedFg" style={styles.clear}>
          {at === null
            ? "Context cleared"
            : `Context cleared · ${clockTime(new Date(at))}`}
        </Text>
      ),
    })),
  ]
  // A steer that waits has the place Infinity, so a minus gives no order.
  rows.sort((a, b) => (a.place < b.place ? -1 : a.place > b.place ? 1 : 0))
  return (
    <View style={styles.blocks}>
      <ShownFiles shown={shown} />
      {rows.map(({ row }) => row)}
    </View>
  )
}

export const TurnView = memo(function TurnView({
  item: { id, turn, child },
  isLast,
  isEnd,
}: {
  item: ThreadItem
  isLast: boolean
  /** Nothing stands under the turn. */
  isEnd: boolean
}) {
  // An open fold of an ended turn holds the texts, in order. One that opened
  // while the turn ran keeps them under it, so nothing moves at the end.
  const [open, setOpen] = useKept<"no" | "steps" | "all">(`fold:${id}`, "no")
  const isInOrder = open === "all" && !turn.running && turn.steps.length > 0
  const live = useLiveRow(turn)
  // A label that holds past the end of the turn keeps the turn live.
  const isHolding = live.mode === "live" && (!turn.running || turn.waiting)
  const subagents = useSubagentRows(turn, isHolding)
  // The rows leave in one frame. The turn keeps its height then, or the list,
  // which stays at its end, drops the text by the height of the rows. The next
  // message takes the room.
  const [tall, setTall] = useState(0)
  const hasRoom = isEnd && !turn.running && subagents.length === 0
  const isRowUp =
    live.mode === "live" || live.mode === "slot" || subagents.length > 0
  // A message or a card answer stands between the answer and the live row.
  const isParted =
    turn.answerStep !== null &&
    [...turn.steers, ...turn.answers].some(
      (one) => one.after === turn.answerStep,
    )
  const editable = isLast ? stoppedMessage(turn) : null
  const earlier = child?.earlier ?? []
  const before = earlierWords(earlier)
  const fold =
    isHolding && turn.fold !== null ? { ...turn.fold, live: true } : turn.fold
  const answer = turn.answer === null ? null : answerText(turn.answer)

  const after = (step: number | null) => (
    <Between
      turn={id}
      shown={turn.shown.filter((one) => one.after === step)}
      steers={turn.steers.filter((one) => one.after === step)}
      answers={turn.answers.filter((one) => one.after === step)}
      clears={turn.clears.filter((one) => one.after === step)}
      editable={editable}
    />
  )
  const inFold = (one: { after: number | null }) =>
    one.after === null || one.after !== turn.answerStep
  const afterInFold = (step: number | null) => {
    const here = (one: { after: number | null; afterStep: number | null }) =>
      inFold(one) && one.afterStep === step
    return (
      <Between
        turn={id}
        shown={turn.shown.filter(here)}
        steers={turn.steers.filter(here)}
        answers={turn.answers.filter(here)}
        clears={turn.clears.filter(here)}
        editable={editable}
      />
    )
  }

  return (
    <View
      style={[styles.blocks, hasRoom && { minHeight: tall }]}
      onLayout={
        subagents.length === 0
          ? undefined
          : (event) => setTall(event.nativeEvent.layout.height)
      }
    >
      {turn.marker ? (
        <QuietLine keepAs={`marker:${id}`} icon={SquareTerminal}>
          A background task ended.
        </QuietLine>
      ) : null}
      {child === null
        ? turn.notices.map((notice, at) => (
            <NoticeRow key={at} keepAs={`notice:${id}:${at}`} notice={notice} />
          ))
        : child.chats.map((chat) => (
            <ChildChatCard key={chat.thread} item={id} chat={chat} />
          ))}
      {turn.messages.map((message, at) => (
        <OwnerMessage
          key={at}
          message={message}
          at={turn.sentAt[at] ?? null}
          isEditable={message === editable}
        />
      ))}
      {turn.startLines.map((line, at) => (
        <SystemLine key={at} keepAs={`start:${id}:${at}`} line={line} />
      ))}
      {fold === null && before === null ? null : (
        <Fold
          fold={fold}
          isWaiting={Boolean(fold?.live) && turn.waiting && !isHolding}
          earlier={before}
          canOpen={turn.steps.length > 0 || before !== null}
          isOpen={open !== "no"}
          onToggle={() =>
            setOpen(
              open !== "no"
                ? "no"
                : turn.running || isHolding
                  ? "steps"
                  : "all",
            )
          }
        >
          {() => (
            <>
              {earlier.map((each) => (
                <EarlierSteps key={each.id} turn={each} />
              ))}
              {isInOrder ? (
                <StepsInOrder turn={turn} after={afterInFold} />
              ) : (
                turn.steps.map((step) => (
                  <StepRow key={step.step.step} turn={turn.id} step={step} />
                ))
              )}
            </>
          )}
        </Fold>
      )}
      {turn.steps.map((step) =>
        step.child === null ? null : (
          <ChildStepRow key={step.step.step} step={step} />
        ),
      )}
      {turn.pullRequests.map((line) => (
        <PullRequestRow key={`${line.repository}#${line.number}`} line={line} />
      ))}
      {isInOrder ? null : (
        <>
          {after(null)}
          {turn.notes.map((note) => (
            <Fragment key={note.step}>
              <Markdown text={note.text} />
              {after(note.step)}
            </Fragment>
          ))}
        </>
      )}
      {answer === null ? null : (
        <View>
          <Markdown text={answer} />
          {isRowUp || (isParted && turn.running) ? null : (
            <Foot
              text={answer}
              at={
                turn.answerStep === null
                  ? null
                  : (turn.stepEnds.get(turn.answerStep)?.at ?? null)
              }
              hidden={turn.running}
            />
          )}
        </View>
      )}
      {turn.answerStep === null ? null : after(turn.answerStep)}
      {turn.receipts.map((receipt) => (
        <ReceiptRow key={receipt.seq} receipt={receipt} />
      ))}
      <LiveSubagents subagents={subagents} />
      <LiveStep draw={live} />
      {isHolding ? null : (
        <>
          {turn.cut === null ? null : (
            <EndLine
              icon="cut"
              text={[turn.cut.text, turn.cut.queue].filter(Boolean).join(" ")}
              hasRetry={turn.cut.action === "retry"}
            />
          )}
          {turn.lines.map((line, at) => (
            <SystemLine key={at} keepAs={`line:${id}:${at}`} line={line} />
          ))}
          {turn.failed === null ? null : (
            <EndLine
              icon="failed"
              text={turn.failed.text}
              hasRetry={turn.failed.retry}
            />
          )}
        </>
      )}
      {turn.reminders.map((line) => (
        <ReminderRow key={line.seq} line={line} />
      ))}
    </View>
  )
})

const RETRY = { type: "turn.retry" } as const

/** Why a turn ended with no answer. Retry starts its last message again. */
function EndLine({
  icon,
  text,
  hasRetry,
}: {
  icon: "cut" | "failed"
  text: string
  hasRetry: boolean
}) {
  const { since } = useThreadParts()
  // The one Retry of this failure, on Home and here.
  const { isOut, failed, send } = useAnswer(RETRY, since)
  const isFailed = icon === "failed"
  return (
    <View style={styles.endLine}>
      <View style={styles.endWords}>
        <FirstLine height={isFailed ? 22 : 18}>
          <Icon
            as={isFailed ? X : RotateCw}
            size={14}
            tone={isFailed ? "fail" : "mutedFg"}
          />
        </FirstLine>
        <Text
          look={isFailed ? "body" : "step"}
          tone={isFailed ? "fail" : "mutedFg"}
          selectable
          style={styles.flex}
        >
          {text}
        </Text>
      </View>
      {hasRetry ? (
        <Button
          id="retry-thread"
          label="Retry"
          alone
          minWidth={78}
          busy={isOut}
          onPress={() => send(RETRY)}
        />
      ) : null}
      {failed === null ? null : <ErrorLine>{failed}</ErrorLine>}
    </View>
  )
}

function PullRequestRow({ line }: { line: PullRequestLine }) {
  const { url } = line
  const words = (
    <>
      <Icon as={GitPullRequest} size={16} tone="pass" />
      <Text look="note" style={styles.number}>
        #{line.number}
      </Text>
      <Text look="note" numberOfLines={1} style={styles.flex}>
        {line.title}
      </Text>
    </>
  )
  const label = `${line.how === "opened" ? "Opened" : "Linked"} pull request ${line.number}. ${line.title}`
  return url === null ? (
    <View accessible accessibilityLabel={label} style={styles.pullRequest}>
      {words}
    </View>
  ) : (
    <Press
      testID="open-pull-request"
      accessibilityRole="link"
      accessibilityLabel={label}
      onPress={() => openLink(url)}
      style={styles.pullRequest}
    >
      {words}
    </Press>
  )
}

/** The questions of a card with what the owner said. */
function AnsweredCard({
  keepAs,
  card,
}: {
  keepAs: string
  card: AnsweredQuestion
}) {
  const [first] = card.rows
  return (
    <QuietLine
      keepAs={keepAs}
      icon={MessageCircleQuestionMark}
      detail={card.rows.map((row, at) => (
        <View key={at}>
          <Text look="step" tone="mutedFg">
            {plainTitle(row.question)}
          </Text>
          <Text look="step" tone={row.skipped ? "mutedFg" : "fg"}>
            {plainTitle(row.answer)}
          </Text>
        </View>
      ))}
    >
      {card.rows.length === 1 && first !== undefined
        ? `${plainTitle(card.title) ?? ""}: ${plainTitle(first.answer) ?? ""}`
        : plainTitle(card.title)}
    </QuietLine>
  )
}

const acts: Record<AutomationReceipt["act"], string> = {
  made: "Made",
  changed: "Changed",
  paused: "Paused",
  resumed: "Resumed",
  deleted: "Deleted",
}

function ReceiptRow({ receipt }: { receipt: AutomationReceipt }) {
  const { after, act } = receipt
  return (
    <QuietLine keepAs={`receipt:${receipt.seq}`} icon={CalendarClock}>
      {`${acts[act]} the ${after.kind} ${after.name} · ${after.words}`}
    </QuietLine>
  )
}

function ReminderRow({ line }: { line: ThreadTurn["reminders"][number] }) {
  const time = useClockValue((now) => reminderTime(line, now))
  return (
    <QuietLine
      keepAs={`reminder:${line.seq}`}
      icon={Bell}
      end={
        <Text look="age" tone="mutedFg">
          {time}
        </Text>
      }
    >
      {line.text}
    </QuietLine>
  )
}

const styles = StyleSheet.create({
  blocks: { gap: 8 },
  clear: { textAlign: "center", paddingVertical: 4 },
  flex: { flex: 1 },
  endLine: { gap: 10 },
  endWords: { flexDirection: "row", gap: 8 },
  pullRequest: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: space.buttonGap,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: radius.button,
    borderCurve: "continuous",
  },
  number: { fontFamily: font.strong },
})
