// What a call sent and got: a diff, a command with its output, or the input
// and the output as they are.
import {
  bashView,
  isBuiltinStep,
  terminalView,
  wholeFiles,
  withWholeText,
  type DiffView,
  type StreamStep,
  type TerminalView,
} from "@jrnxf/tiller/chat/client"
import { useEffect, useMemo, useState } from "react"
import { ScrollView, StyleSheet, View } from "react-native"

import { ErrorLine } from "../ui/error-line"
import { Press } from "../ui/press"
import { font, Text } from "../ui/text"
import { color } from "../ui/theme"
import { CodeBlock, CodeBox, CopyButton } from "./code-block"
import { useThreadParts } from "./context"

/** More lines than this open with a press. A long text takes long to place. */
const LINES_FIRST = 120

const marks: Record<string, string> = { added: "+", removed: "−" }

/** "+3 −1", in their colors. */
export function DiffCounts({ view }: { view: DiffView }) {
  if (view.added === null || view.removed === null) return null
  return (
    <Text look="age" style={{ fontFamily: font.mono }}>
      <Text look="age" tone="pass" style={{ fontFamily: font.mono }}>
        +{view.added}
      </Text>
      {"  "}
      <Text look="age" tone="fail" style={{ fontFamily: font.mono }}>
        −{view.removed}
      </Text>
    </Text>
  )
}

export function DiffBox({
  view,
  title = view.path,
}: {
  view: DiffView
  title?: string
}) {
  const [isWhole, setWhole] = useState(false)
  const lines = isWhole ? view.lines : view.lines.slice(0, LINES_FIRST)
  return (
    <CodeBox title={title} end={<DiffCounts view={view} />}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <View style={styles.diff}>
          {lines.map((line, at) => (
            // The lines of one diff never reorder.
            <View
              key={at}
              style={[
                styles.diffLine,
                line.kind === "added" && styles.added,
                line.kind === "removed" && styles.removed,
              ]}
            >
              <Text
                look="command"
                tone={"text" in line && line.kind !== "note" ? "fg" : "mutedFg"}
                style={styles.diffText}
              >
                {marks[line.kind] ?? " "}{" "}
                {line.kind === "gap"
                  ? "…"
                  : line.kind === "cut"
                    ? "The middle of the diff is cut."
                    : line.text}
              </Text>
            </View>
          ))}
        </View>
      </ScrollView>
      {lines.length < view.lines.length ? (
        <WholeButton
          label={`Show all ${view.lines.length} lines`}
          onPress={() => setWhole(true)}
        />
      ) : null}
    </CodeBox>
  )
}

function endWords({ end }: TerminalView): string {
  switch (end.kind) {
    case "exit":
      return end.code === 0 ? "" : `Exit code ${end.code}`
    case "timeout":
      return `Stopped at its limit of ${end.limitSec}s`
    case "background":
      return "Goes on in the background"
    case "interrupted":
      return "Stopped by a restart"
    default:
      return ""
  }
}

export function Terminal({ view, foot }: { view: TerminalView; foot: string }) {
  const { cut } = view
  const middle =
    cut === null
      ? null
      : cut.at === "all"
        ? "The output is not here."
        : cut.at === "start"
          ? "The start of the output is cut."
          : cut.at === "end"
            ? "The end of the output is cut."
            : "The middle of the output is cut."
  const parts = [
    cut?.at === "start" ? middle : null,
    view.head.trimEnd(),
    cut?.at === "start" ? null : middle,
    view.tail,
  ].filter((part) => part !== null && part !== "")
  const words = [endWords(view), foot].filter((part) => part !== "").join(" · ")
  return (
    <>
      <CodeBox
        title="Command"
        end={
          <CopyButton
            id="copy-code"
            label="Copy the command"
            text={view.command}
          />
        }
      >
        <Text look="command" selectable style={styles.command}>
          {view.command}
        </Text>
        {parts.length === 0 ? null : (
          <Output text={parts.join("\n")} label="output" />
        )}
      </CodeBox>
      {words === "" ? null : (
        <Text look="meta" tone="mutedFg">
          {words}
        </Text>
      )}
    </>
  )
}

/** A long output starts at its end, where the result of a command is. */
function Output({ text, label }: { text: string; label: string }) {
  const [isWhole, setWhole] = useState(false)
  const lines = useMemo(() => text.split("\n"), [text])
  const shown = isWhole ? text : lines.slice(-LINES_FIRST).join("\n")
  return (
    <View style={styles.output}>
      {!isWhole && lines.length > LINES_FIRST ? (
        <WholeButton
          label={`Show all ${lines.length} lines of the ${label}`}
          onPress={() => setWhole(true)}
        />
      ) : null}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.outputText}
      >
        <Text look="command" tone="softFg" selectable>
          {shown}
        </Text>
      </ScrollView>
    </View>
  )
}

function WholeButton({
  label,
  busy = false,
  onPress,
}: {
  label: string
  busy?: boolean
  onPress: () => void
}) {
  return (
    <Press
      testID="show-whole"
      disabled={busy}
      onPress={onPress}
      style={[styles.whole, busy && styles.busy]}
    >
      <Text look="step" tone="mutedFg" style={{ fontFamily: font.medium }}>
        {label}
      </Text>
    </Press>
  )
}

/** The whole texts of a part that the runner cut (thread protocol issue 15). */
export function useWhole(files: readonly string[] | null, part: string) {
  const { reads } = useThreadParts()
  const [texts, setTexts] = useState<ReadonlyMap<string, string> | null>(null)
  const [state, setState] = useState<"rest" | "busy" | "failed">("rest")
  const [stop] = useState(() => new AbortController())
  useEffect(() => () => stop.abort(), [stop])
  if (files === null || texts !== null) return { texts, action: null }
  async function load(ids: readonly string[]) {
    setState("busy")
    try {
      const all = await Promise.all(
        ids.map((id) => reads.attachmentText(id, stop.signal)),
      )
      setTexts(new Map(ids.map((id, at) => [id, all[at] ?? ""])))
    } catch {
      if (!stop.signal.aborted) setState("failed")
    }
  }
  return {
    texts,
    action: (
      <View>
        <WholeButton
          label={`Show the whole ${part}`}
          busy={state === "busy"}
          onPress={() => void load(files)}
        />
        {state === "failed" ? (
          <ErrorLine>{`The whole ${part} did not load.`}</ErrorLine>
        ) : null}
      </View>
    ),
  }
}

export function CallDetail({
  step: stored,
  foot,
}: {
  step: StreamStep
  foot: string
}) {
  const output = useWhole(wholeFiles(stored, "output"), "output")
  const input = useWhole(wholeFiles(stored, "input"), "input")
  let step = stored
  if (output.texts !== null) step = withWholeText(step, "output", output.texts)
  if (input.texts !== null) step = withWholeText(step, "input", input.texts)
  // A step of a thread names no format. A command shows as a terminal.
  const terminal: StreamStep | null =
    step.toolName === "Bash" ? { ...step, format: "terminal" } : null
  const view =
    terminal === null
      ? null
      : isBuiltinStep(terminal)
        ? bashView(terminal)
        : terminalView(terminal)
  if (view !== null && !(step.isError && view.end.kind === "unknown")) {
    return (
      <>
        <Terminal view={view} foot={foot} />
        {input.action}
        {output.action}
      </>
    )
  }
  return (
    <>
      {step.input === null ? null : (
        <CodeBlock
          language="Input"
          code={JSON.stringify(step.input, null, 2)}
        />
      )}
      {input.action}
      {step.output === null || step.output === "" ? null : (
        <CodeBox
          title={step.isError ? "Error" : "Output"}
          end={
            <CopyButton
              id="copy-code"
              label="Copy the output"
              text={step.output}
            />
          }
        >
          <Output text={step.output} label="output" />
        </CodeBox>
      )}
      {output.action}
      {foot === "" ? null : (
        <Text look="meta" tone="mutedFg">
          {foot}
        </Text>
      )}
    </>
  )
}

const styles = StyleSheet.create({
  diff: { paddingVertical: 8, minWidth: "100%" },
  diffLine: { paddingHorizontal: 12 },
  diffText: { fontSize: 12, lineHeight: 19 },
  added: { backgroundColor: color.passSoft },
  removed: { backgroundColor: color.failSoft },
  command: { paddingHorizontal: 12, paddingVertical: 10 },
  output: { borderTopWidth: 1, borderTopColor: color.border },
  outputText: { paddingHorizontal: 12, paddingVertical: 10 },
  whole: {
    minHeight: 36,
    justifyContent: "center",
    paddingHorizontal: 12,
    alignSelf: "flex-start",
  },
  busy: { opacity: 0.4 },
})
