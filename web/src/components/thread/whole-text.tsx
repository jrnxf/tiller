// "Show the whole output" (thread protocol issue 15): the runner cuts a
// string over the entry limit and keeps the whole string in a file (issue
// 08). The action reads the file from the source of the thread, and the
// part shows the whole text in place of the cut one.
import {
  wholeFiles,
  withWholeText,
  type StreamStep,
} from "@jrnxf/tiller/chat/client"
import { useQuery } from "@tanstack/react-query"
import * as React from "react"

import { useThreadActions } from "./thread-actions"
import { CallDetail } from "@/components/chat/call-detail"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"

export type WholeText = {
  /** The whole text of each file, once it came. Null before. */
  texts: ReadonlyMap<string, string> | null
  /** The row under the part: the action, the skeleton or the failure. Null for none. */
  action: React.ReactNode
}

/** The part that the action shows whole. It names the action. */
export type WholePart = "input" | "output" | "text"

type ActionState = "none" | "show" | "busy" | "less" | "failed"

/** Keeps the focus on the action row when one state takes the place of another. */
type FocusKeep = {
  onFocus: (event: React.FocusEvent<HTMLButtonElement>) => void
  onBlur: (event: React.FocusEvent<HTMLButtonElement>) => void
}

/**
 * The whole texts of the files of one cut part. `files` is null when the
 * part has no cut, or a cut with no file: then there is no action. The ids
 * name the bytes (a hash), so a text never changes: it stays in the cache.
 */
export function useWholeText(
  files: readonly string[] | null,
  part: WholePart,
): WholeText {
  const actions = useThreadActions()
  // Open: the part shows its whole text. "Show less" goes back to the cut
  // text, and the text stays in the cache for the next open.
  const [open, setOpen] = React.useState(false)
  const client = actions?.client ?? null
  const query = useQuery({
    queryKey: [
      "protocol",
      "attachment",
      actions?.threadId ?? null,
      files?.join(",") ?? "",
    ],
    queryFn: async ({ signal }) => {
      if (client === null || files === null) return new Map<string, string>()
      const texts = await Promise.all(
        files.map((file) => client.attachmentText(file, signal)),
      )
      return new Map(files.map((file, index) => [file, texts[index] ?? ""]))
    },
    enabled: open && client !== null && files !== null,
    staleTime: Infinity,
    retry: false,
  })
  let state: ActionState = "busy"
  if (client === null || files === null) state = "none"
  else if (!open) state = "show"
  else if (query.isSuccess) state = "less"
  // A retry keeps the error status while it fetches: it shows the skeleton.
  else if (query.isError && !query.isFetching) state = "failed"
  // The show, busy and "Show less" states are one button, so the focus
  // stays on it. The failure row has its own button: when it takes the
  // place of the focused button, or gives its place back, the browser
  // drops the focus to the page. Then the focus goes to the new button.
  // A move of the focus to another control clears the record, so this
  // never takes the focus from where the user put it.
  const target = React.useRef<HTMLButtonElement | null>(null)
  const focused = React.useRef<HTMLButtonElement | null>(null)
  React.useLayoutEffect(() => {
    const last = focused.current
    if (last === null || last.isConnected) return
    const active = document.activeElement
    if (active !== null && active !== document.body) return
    target.current?.focus()
  })
  const keep: FocusKeep = {
    onFocus: (event) => {
      focused.current = event.currentTarget
    },
    onBlur: (event) => {
      // The record stays only when the window lost the focus. A move to
      // another control, or a click on an empty part of the page, clears
      // it. A button that leaves the page calls no onBlur: React DOM turns
      // its events off during a commit, so the record stays for the effect.
      if (
        event.relatedTarget !== null ||
        (event.currentTarget.isConnected && document.hasFocus())
      )
        focused.current = null
    },
  }
  // Each state keeps a row of the same height, so nothing under the part
  // moves when the text comes.
  if (state === "none") return { texts: null, action: null }
  if (state === "show") {
    return {
      texts: null,
      action: (
        <ActionRow
          slot="whole-text-show"
          buttonRef={target}
          keep={keep}
          onClick={() => setOpen(true)}
        >
          Show the whole {part}
        </ActionRow>
      ),
    }
  }
  if (state === "less" && query.isSuccess) {
    return {
      texts: query.data,
      action: (
        // Two parts can be open at once: the name tells their buttons
        // apart, and it starts with the text on the button.
        <ActionRow
          slot="whole-text-less"
          name={`Show less of the ${part}`}
          buttonRef={target}
          keep={keep}
          onClick={() => setOpen(false)}
        >
          Show less
        </ActionRow>
      ),
    }
  }
  if (state === "failed" && query.isError) {
    return {
      texts: null,
      action: (
        <p
          data-slot="whole-text-failed"
          role="alert"
          className="flex h-6 items-center gap-2 text-xs text-destructive"
        >
          <span className="min-w-0 truncate">
            The whole {part} did not load. {query.error.message}
          </span>
          <span className="text-foreground">
            <Button
              ref={target}
              size="xs"
              variant="ghost"
              // Two rows can fail at once: the name tells their buttons apart.
              aria-label={`Retry the whole ${part}`}
              onFocus={keep.onFocus}
              onBlur={keep.onBlur}
              onClick={() => void query.refetch()}
            >
              Retry
            </Button>
          </span>
        </p>
      ),
    }
  }
  // A line of text in the place of the action, at its height. It is the
  // same button, busy, so the focus stays on it while the text loads.
  return {
    texts: null,
    action: (
      <ActionRow
        slot="whole-text-loading"
        name={`Loading the whole ${part}`}
        busy
        buttonRef={target}
        keep={keep}
      >
        <Skeleton render={<span />} className="-ml-px h-3 w-48" />
      </ActionRow>
    ),
  }
}

function ActionRow({
  slot,
  name,
  busy = false,
  buttonRef,
  keep,
  onClick,
  children,
}: {
  slot: string
  /** The accessible name, when the text on the button is not enough. */
  name?: string
  /** Busy: the text loads, and a press does nothing. */
  busy?: boolean
  buttonRef: React.Ref<HTMLButtonElement>
  keep: FocusKeep
  onClick?: () => void
  children: React.ReactNode
}) {
  return (
    <div className="flex h-6 items-center text-muted-foreground">
      <Button
        ref={buttonRef}
        data-slot={slot}
        size="xs"
        variant="ghost"
        aria-label={name}
        aria-busy={busy || undefined}
        // Not aria-disabled: its style would dim the skeleton. A busy
        // button shows no hover color and does not move on a press.
        // oxlint-disable-next-line shadcn/no-restyle -- the ghost hover color is the color of the skeleton, so it would hide the skeleton under the pointer
        className="aria-busy:hover:bg-transparent aria-busy:active:translate-y-0 dark:aria-busy:hover:bg-transparent"
        onFocus={keep.onFocus}
        onBlur={keep.onBlur}
        onClick={onClick}
      >
        {children}
      </Button>
    </div>
  )
}

/**
 * What a call of the thread sent and got, as the run page shows it. A cut
 * input or output has an action right under it that shows its whole text
 * in place. The output is the last block of a call, so its action sits
 * under the call.
 */
export function ThreadCallDetail({
  step: stored,
  foot,
}: {
  step: StreamStep
  /** One line under the output, as "Ran for 2s". */
  foot?: string
}) {
  const output = useWholeText(wholeFiles(stored, "output"), "output")
  const input = useWholeText(wholeFiles(stored, "input"), "input")
  let step = stored
  if (output.texts !== null) step = withWholeText(step, "output", output.texts)
  if (input.texts !== null) step = withWholeText(step, "input", input.texts)
  // A thread `step.start` names no format. A command shows as a terminal.
  if (step.toolName === "Bash" && step.format === null) {
    step = { ...step, format: "terminal" }
  }
  return (
    <div className="flex flex-col gap-1">
      <CallDetail step={step} inputAction={input.action} foot={foot} />
      {output.action}
    </div>
  )
}
