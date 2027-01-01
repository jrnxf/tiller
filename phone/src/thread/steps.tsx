// The steps of a turn, folded into one line that opens them. "Working 12s"
// while the turn runs, then "Worked for 13s" in the same place.
import {
  formatDuration,
  formatLiveDuration,
  formatStepDuration,
  type ThreadStep,
  type ThreadTurn,
} from "@jrnxf/tiller/chat/client"
import { stepDiff } from "@shared/thread/step-diff"
import {
  opensDetail,
  ranFor,
  stepWords,
  textsOf,
} from "@shared/thread/turn-words"
import {
  Brain,
  ChevronDown,
  ChevronRight,
  FilePen,
  FileText,
  Folder,
  GitFork,
  Hourglass,
  ListChecks,
  MessageSquareText,
  Search,
  Sparkles,
  Terminal,
  Trash2,
  Wrench,
  type LucideIcon,
} from "lucide-react-native"
import { Fragment, type ReactNode } from "react"
import { StyleSheet, View } from "react-native"
import Animated, { useReducedMotion } from "react-native-reanimated"

import { Icon } from "../ui/icon"
import { Leaf } from "../ui/leaf"
import { Press } from "../ui/press"
import { Text } from "../ui/text"
import { motion } from "../ui/theme"
import { CallDetail, DiffBox, DiffCounts } from "./detail"
import { Opened, QuietLine } from "./lines"
import { Markdown } from "./markdown"

const verbIcons: Record<string, LucideIcon> = {
  Thought: Brain,
  Said: MessageSquareText,
  Read: FileText,
  Search,
  List: Folder,
  Edit: FilePen,
  Delete: Trash2,
  Run: Terminal,
  Plan: ListChecks,
  Skill: Sparkles,
  Start: GitFork,
  Wait: Hourglass,
}

export function StepRow({ turn, step }: { turn: string; step: ThreadStep }) {
  const diff = stepDiff(step.step)
  const detail =
    diff !== null ? (
      <DiffBox view={diff.view} />
    ) : opensDetail(step) ? (
      <CallDetail step={step.step} foot={ranFor(step)} />
    ) : undefined
  return (
    <QuietLine
      keepAs={`step:${turn}:${step.step.step}`}
      icon={verbIcons[step.verb] ?? Wrench}
      oneLine
      detail={detail}
      end={
        <View style={styles.end}>
          {step.step.isError ? (
            <Text look="age" tone="fail">
              Failed
            </Text>
          ) : null}
          {diff === null ? (
            step.step.kind === "tool" ? (
              <Text look="age" tone="mutedFg">
                {formatStepDuration(step.ms)}
              </Text>
            ) : null
          ) : (
            <DiffCounts view={diff.view} />
          )}
        </View>
      }
    >
      {stepWords(step)}
    </QuietLine>
  )
}

/** "2 earlier notes", or null when the earlier turns left nothing to open. */
export function earlierWords(earlier: readonly ThreadTurn[]): string | null {
  const notes = earlier.flatMap(textsOf).length
  if (notes > 0) return `${notes} earlier ${notes === 1 ? "note" : "notes"}`
  const steps = earlier.flatMap((turn) => turn.steps).length
  if (steps > 0) return `${steps} earlier ${steps === 1 ? "step" : "steps"}`
  return null
}

function foldWords(
  fold: NonNullable<ThreadTurn["fold"]>,
  isWaiting: boolean,
): { words: string; time: string } {
  if (isWaiting) {
    return { words: "Waiting for you", time: formatLiveDuration(fold.workMs) }
  }
  if (fold.live) {
    return { words: "Working", time: formatLiveDuration(fold.workMs) }
  }
  return fold.workMs < 500
    ? { words: "Worked", time: "" }
    : { words: "Worked for", time: formatDuration(fold.workMs / 1000) }
}

export function Fold({
  fold,
  isWaiting,
  earlier,
  canOpen,
  isOpen,
  onToggle,
  children,
}: {
  /** Null for a turn of text alone, whose line only opens `earlier`. */
  fold: ThreadTurn["fold"]
  isWaiting: boolean
  earlier: string | null
  canOpen: boolean
  isOpen: boolean
  onToggle: () => void
  /** Drawn only while the fold is open. */
  children: () => ReactNode
}) {
  const said = fold === null ? null : foldWords(fold, isWaiting)
  const more = [
    fold === null || fold.children === 0
      ? null
      : fold.children === 1
        ? "1 child thread"
        : `${fold.children} child threads`,
    earlier,
  ].filter((part) => part !== null)
  return (
    <View>
      <Press
        testID="fold-turn"
        disabled={!canOpen}
        accessibilityState={{ expanded: isOpen, disabled: !canOpen }}
        accessibilityHint={canOpen ? "Shows the steps" : undefined}
        hitSlop={{ top: 6, bottom: 6, right: 60 }}
        onPress={onToggle}
        style={styles.fold}
      >
        {said === null ? null : (
          <Text look="step" tone="mutedFg">
            {said.words}
            {said.time === "" ? null : (
              <Text look="meta" tone="mutedFg" style={styles.count}>
                {`  ${said.time}`}
              </Text>
            )}
          </Text>
        )}
        {more.map((part, at) => (
          <Text key={part} look="step" tone="mutedFg">
            {said !== null || at > 0 ? `· ${part}` : part}
          </Text>
        ))}
        {fold?.live && !isOpen ? (
          <PulseLeaf isStill={isWaiting} />
        ) : canOpen ? (
          <Icon as={isOpen ? ChevronDown : ChevronRight} size={13} />
        ) : null}
      </Press>
      {isOpen && canOpen ? <Opened>{children()}</Opened> : null}
    </View>
  )
}

/** The leaf pulses while the agent works, and holds still while it waits. */
function PulseLeaf({ isStill }: { isStill: boolean }) {
  const reduced = useReducedMotion()
  return (
    <Animated.View
      style={
        isStill || reduced
          ? null
          : {
              animationName: {
                "0%": { opacity: motion.leafPulse.from },
                "50%": { opacity: motion.leafPulse.to },
                "100%": { opacity: motion.leafPulse.from },
              },
              animationDuration: motion.leafPulse.ms,
              animationIterationCount: "infinite",
              animationTimingFunction: "ease-in-out",
            }
      }
    >
      <Leaf size={14} />
    </Animated.View>
  )
}

/**
 * The steps of an ended turn with its texts between them, as they came. What
 * comes after the answer stays under it. `after`: what came after a step.
 */
export function StepsInOrder({
  turn,
  after,
}: {
  turn: ThreadTurn
  after: (step: number | null) => ReactNode
}) {
  const { steps, notes, answerStep } = turn
  const places = new Set([
    ...steps.map(({ step }) => step.step),
    ...notes.map(({ step }) => step),
    ...[...turn.shown, ...turn.steers, ...turn.answers, ...turn.clears]
      .filter((one) => one.after === null || one.after !== answerStep)
      .flatMap(({ afterStep }) => afterStep ?? []),
  ])
  const rows = new Map(steps.map((step) => [step.step.step, step]))
  const texts = new Map(notes.map((note) => [note.step, note]))
  return (
    <>
      {after(null)}
      {[...places]
        .toSorted((a, b) => a - b)
        .map((place) => {
          const step = rows.get(place)
          const note = texts.get(place)
          return (
            <Fragment key={place}>
              {step === undefined ? null : (
                <StepRow turn={turn.id} step={step} />
              )}
              {note === undefined ? null : (
                <View style={styles.note}>
                  <Markdown text={note.text} />
                </View>
              )}
              {after(place)}
            </Fragment>
          )
        })}
    </>
  )
}

/** A turn before the last one of a child chat: its steps and its texts. */
export function EarlierSteps({ turn }: { turn: ThreadTurn }) {
  return [
    ...turn.steps.map((step) => ({
      place: step.step.step,
      row: <StepRow turn={turn.id} step={step} />,
    })),
    ...textsOf(turn).map(({ step, text }) => ({
      place: step,
      row: (
        <View style={styles.note}>
          <Markdown size="note" text={text} />
        </View>
      ),
    })),
  ]
    .toSorted((a, b) => a.place - b.place)
    .map(({ place, row }) => <Fragment key={place}>{row}</Fragment>)
}

const styles = StyleSheet.create({
  end: { flexDirection: "row", alignItems: "center", gap: 6 },
  fold: {
    minHeight: 28,
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 6,
  },
  count: { fontVariant: ["tabular-nums"] },
  note: { paddingVertical: 4 },
})
