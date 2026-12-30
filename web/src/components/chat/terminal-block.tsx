import {
  formatCount,
  formatDuration,
  formatLiveDuration,
  type TerminalEnd,
  type TerminalView,
} from "@jrnxf/tiller/chat/client"
import { ChevronDownIcon, TimerIcon } from "lucide-react"
import * as React from "react"

import { Meter } from "./meter"
import { WrapToggle } from "./wrap-toggle"
import { Button } from "@/components/ui/button"
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockFooter,
  CodeBlockHeader,
  CodeBlockLine,
  CodeBlockTitle,
} from "@/components/ui/code-block"
import { useElapsedMs } from "@/hooks/use-elapsed-ms"
import { cn } from "@/lib/utils"

const pill =
  "inline-flex h-5 shrink-0 items-center gap-1 rounded-full px-2 text-[0.6875rem] font-medium whitespace-nowrap"

/** How the command ended. A kill with no exit code says so in words. */
function EndPill({ end }: { end: TerminalEnd }) {
  switch (end.kind) {
    case "running":
      return (
        <span className={cn(pill, "bg-live-soft text-live")}>
          <span className="live-dot" />
          running
        </span>
      )
    case "exit":
      return (
        <span
          className={cn(
            pill,
            "border font-mono",
            end.code === 0
              ? "text-muted-foreground"
              : "border-destructive/30 text-destructive",
          )}
        >
          exit {end.code}
        </span>
      )
    case "timeout":
      return (
        <span className={cn(pill, "bg-attn-soft text-attn")}>
          <TimerIcon className="size-3" />
          killed at {formatDuration(end.limitSec)}
        </span>
      )
    case "background":
      return (
        <span className={cn(pill, "border text-muted-foreground")}>
          {end.limitSec !== null && <TimerIcon className="size-3" />}
          {backgroundWords(end.limitSec)}
        </span>
      )
    case "interrupted":
      return (
        <span className={cn(pill, "bg-attn-soft text-attn")}>host stopped</span>
      )
    case "stopped":
      return (
        <span className={cn(pill, "border text-muted-foreground")}>
          stopped
        </span>
      )
    case "unknown":
      return null
  }
}

/** "background at 2m", or "background" for a command that started there. */
function backgroundWords(limitSec: number | null): string {
  return limitSec === null
    ? "background"
    : `background at ${formatDuration(limitSec)}`
}

/** The same words for the line of the step, which shows when it is closed. */
export function TerminalEndNote({ end }: { end: TerminalEnd }) {
  switch (end.kind) {
    case "exit":
      return (
        <span className={cn(end.code !== 0 && "text-destructive")}>
          exit {end.code}
        </span>
      )
    case "timeout":
      return (
        <span className="text-attn">
          killed at {formatDuration(end.limitSec)}
        </span>
      )
    case "background":
      return <span>{backgroundWords(end.limitSec)}</span>
    case "interrupted":
      return <span className="text-attn">host stopped</span>
    case "running":
    case "stopped":
    case "unknown":
      return null
  }
}

/**
 * True while the text of the element is wider than the element. A new text
 * can overflow a box that keeps its size, as when the input of a live call
 * comes after its step starts, so a change of `text` measures again too.
 */
function useOverflows(
  ref: React.RefObject<HTMLElement | null>,
  text: string,
): boolean {
  const [overflows, setOverflows] = React.useState(false)
  React.useLayoutEffect(() => {
    const element = ref.current
    if (element === null) return
    const measure = () =>
      setOverflows(element.scrollWidth > element.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- new text measures again
  }, [ref, text])
  return overflows
}

// How much of a text finds it in another one.
const PROBE_CHARS = 200

/** The lines that came in front of a text, less the lines that left it. */
function linesInFront(before: string, now: string): number {
  const left = before.indexOf(now.slice(0, PROBE_CHARS))
  if (left >= 0) return 1 - before.slice(0, left).split("\n").length
  const came = now.indexOf(before.slice(0, PROBE_CHARS))
  return came < 0 ? 0 : now.slice(0, came).split("\n").length - 1
}

/**
 * Keeps a live output at its newest line, as a terminal does, until the
 * reader scrolls up. Then the lines that the reader sees stay in place, also
 * when the output loses its start. It follows again when the reader is back
 * at the end. The final output keeps the place of the live one. The result
 * is the scroll handler of the element.
 */
function useFollowEnd(
  ref: React.RefObject<HTMLElement | null>,
  text: string,
  live: boolean,
  stands: boolean,
): React.UIEventHandler<HTMLElement> {
  const atEnd = React.useRef(true)
  const last = React.useRef({ text, live })
  React.useLayoutEffect(() => {
    const element = ref.current
    const before = last.current
    last.current = { text, live }
    if (element === null || (!live && !before.live)) return
    if (atEnd.current) element.scrollTop = element.scrollHeight
    else if (before.text !== "" && !text.startsWith(before.text)) {
      element.scrollTop +=
        linesInFront(before.text, text) *
        Number.parseFloat(getComputedStyle(element).lineHeight)
    }
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the line that says that the output stands still scrolls to the end too
  }, [ref, text, live, stands])
  return React.useCallback((event) => {
    const element = event.currentTarget
    atEnd.current =
      element.scrollHeight - element.scrollTop - element.clientHeight < 8
  }, [])
}

/**
 * The line at a cut. The lines of an output can be far wider than the block,
 * so the words stay in the part of the line that shows: they have the width
 * of the block and stick to its left edge.
 */
function CutLine({
  className,
  children,
}: {
  className?: string
  children: string
}) {
  return (
    <CodeBlockLine
      className={cn(
        "border-y border-dashed bg-subtle py-1 font-sans text-muted-foreground",
        className,
      )}
    >
      <span className="sticky left-0 inline-block w-[calc(100cqw-1.25rem)] text-center">
        {children}
      </span>
    </CodeBlockLine>
  )
}

const footerClass = "border-t pt-2 text-[0.6875rem] leading-4"

/** The bar of the time used against the time limit of the command. */
function TimeBar({
  startedAt,
  limitSec,
}: {
  startedAt: number
  limitSec: number
}) {
  const elapsed = useElapsedMs(startedAt) ?? 0
  return (
    <CodeBlockFooter className="flex-col items-stretch gap-1.5 border-t pt-2">
      <Meter
        value={Math.min(100, (elapsed / (limitSec * 1000)) * 100)}
        label="Time used of the limit"
        tone="live"
        className="h-1"
      />
      <span className="flex justify-between text-[0.6875rem] leading-4 num">
        <span>{formatLiveDuration(elapsed)}</span>
        <span>killed at {formatDuration(limitSec)}</span>
      </span>
    </CodeBlockFooter>
  )
}

/**
 * The terminal block of a tool step (M4 8, E1 and E2). The header holds the
 * command on one line, and an arrow opens a command that does not fit. The
 * pill says how the command ended. The footer shows only what the rest of
 * the step does not say: the time limit of a live command, a cut, or a kill
 * with no exit code.
 */
export function TerminalBlock({
  view,
  startedAt,
  limitSec,
  foot = "",
}: {
  view: TerminalView
  /** When the call could start, on the clock of the runner, for the time bar. */
  startedAt: number | null
  /** The time limit of the command in seconds, when the stream gave it. */
  limitSec: number | null
  /** One line under the output, as "Ran for 2s". */
  foot?: string
}) {
  const { command, end, head, tail, cut, stands = false } = view
  const [open, setOpen] = React.useState(false)
  const [wrap, setWrap] = React.useState(false)
  const title = React.useRef<HTMLDivElement>(null)
  const [firstLine = ""] = command.split("\n")
  const overflows = useOverflows(title, firstLine)
  const live = end.kind === "running"
  const content = React.useRef<HTMLPreElement>(null)
  const onScroll = useFollowEnd(content, head, live, stands)
  // An open command has no cut text, so it keeps its arrow.
  const folds = open || overflows || command.includes("\n")
  return (
    <CodeBlock
      data-slot="terminal-block"
      data-end={end.kind}
      size="sm"
      className="bg-background"
    >
      <CodeBlockHeader className="items-start">
        <CodeBlockTitle
          ref={title}
          className={cn(
            "flex-1 font-mono leading-6",
            open && "wrap-break-word whitespace-pre-wrap",
          )}
        >
          <span className="text-muted-foreground select-none">$ </span>
          {open ? command : firstLine}
        </CodeBlockTitle>
        <CodeBlockActions className="my-0 h-6 items-center">
          {folds && (
            <Button
              variant="ghost"
              size="icon-xs"
              aria-expanded={open}
              aria-label={open ? "Show one line" : "Show the whole command"}
              className="text-muted-foreground hover:text-foreground"
              onClick={() => setOpen((value) => !value)}
            >
              <ChevronDownIcon
                className={cn("transition-transform", open && "rotate-180")}
              />
            </Button>
          )}
          <EndPill end={end} />
          <WrapToggle wrap={wrap} onChange={setWrap} />
          <CodeBlockCopyButton
            value={view.text}
            aria-label="Copy the output"
            className="text-muted-foreground hover:text-foreground"
          />
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent
        ref={content}
        onScroll={onScroll}
        wrap={wrap}
        className="@container max-h-72"
      >
        {cut?.at === "start" && (
          <CutLine className="mb-1.5">
            The start of the output does not show here.
          </CutLine>
        )}
        {head === "" && tail === null ? (
          <CodeBlockLine className="text-muted-foreground">
            {live
              ? "No output yet."
              : cut?.at === "all"
                ? "The output was not kept."
                : "(no output)"}
          </CodeBlockLine>
        ) : (
          <CodeBlockLine>{head}</CodeBlockLine>
        )}
        {stands && (
          <CutLine className="mt-1.5">
            The live output ends here. The rest shows when the command ends.
          </CutLine>
        )}
        {cut?.at === "end" && (
          <CutLine className="mt-1.5">
            The rest of the output is cut here.
          </CutLine>
        )}
        {tail !== null && (
          <>
            <CutLine className="my-1.5">
              The middle of the output is cut here.
            </CutLine>
            <CodeBlockLine>{tail}</CodeBlockLine>
          </>
        )}
      </CodeBlockContent>
      {live && startedAt !== null && limitSec !== null && (
        <TimeBar startedAt={startedAt} limitSec={limitSec} />
      )}
      {!live && cut?.at === "middle" && (
        <CodeBlockFooter
          className={cn(footerClass, "flex-wrap gap-x-4 gap-y-0.5")}
        >
          <span className="num">
            The agent got the first {formatCount(cut.headChars)} and the last{" "}
            {formatCount(cut.tailChars)} characters.
          </span>
          <span className="ml-auto min-w-0 font-mono wrap-anywhere">
            {cut.log}
          </span>
        </CodeBlockFooter>
      )}
      {!live && cut?.at === "end" && (
        <CodeBlockFooter
          className={cn(footerClass, "flex-wrap gap-x-4 gap-y-0.5")}
        >
          <span className="num">
            The agent got the first {formatCount(cut.headChars)} characters.
          </span>
          <span className="ml-auto min-w-0 font-mono wrap-anywhere">
            {cut.log}
          </span>
        </CodeBlockFooter>
      )}
      {end.kind === "timeout" && (
        <CodeBlockFooter className={footerClass}>
          The command passed its time limit and was killed. It has no exit code.
        </CodeBlockFooter>
      )}
      {end.kind === "background" && (
        <CodeBlockFooter
          className={cn(footerClass, "flex-wrap gap-x-4 gap-y-0.5")}
        >
          <span>
            {end.limitSec === null
              ? "The command runs in the background."
              : "The command passed its time limit and goes on in the background."}
          </span>
          <span className="ml-auto min-w-0 font-mono wrap-anywhere">
            {end.log}
          </span>
        </CodeBlockFooter>
      )}
      {end.kind === "interrupted" && (
        <CodeBlockFooter className={footerClass}>
          The host stopped during this command. It has no exit code. Its files
          are in the workspace.
        </CodeBlockFooter>
      )}
      {foot !== "" && (
        <div className="border-t pt-2">
          <CodeBlockFooter>
            <span className="meta-size leading-4">{foot}</span>
          </CodeBlockFooter>
        </div>
      )}
    </CodeBlock>
  )
}
