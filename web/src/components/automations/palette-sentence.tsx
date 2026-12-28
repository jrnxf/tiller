// The sentence row of the palette (automations spec 5.13 and 5.15): what
// tiller read in the text of the field, as one row of the list. It shows the
// data of the preview of the Automations page, so both give one answer. The
// row holds no button, because it is an option of a list: Enter and ⌘Enter
// of the palette, and its foot, call the handle.
//
// It loads with its own chunk, because the preview brings the words of the
// schedules (cronstrue).
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { BellIcon, CalendarClockIcon } from "lucide-react"
import * as React from "react"

import { KindTile } from "./kind-tile"
import {
  SENTENCE_LINES,
  SentenceSkeleton,
  type SentenceFoot,
} from "./palette-sentence-parts"
import { EVENT_ICONS } from "./trigger-icon"
import { useNewAutomationDraft } from "./use-new-automation-draft"
import {
  loadNewAutomationDefaults,
  useNewAutomationDefaults,
} from "@/api/automation-defaults"
import { useAutomationMachines } from "@/api/automation-machines"
import { macInSentence } from "@/api/automation-summary"
import { automationSettingsQuery } from "@/api/automations"
import { nextTimes } from "@/api/receipt-view"
import { useIsCut } from "@/hooks/use-is-cut"
import { useMinute } from "@/hooks/use-minute"
import { cn } from "@/lib/utils"

import type { Automation } from "@jrnxf/tiller/chat/protocol"

import type { DraftPreview } from "@/api/automation-draft-view"
import type { AutomationFormStart } from "@/api/automation-form-start"

const noReader = (machine: string) =>
  `The agent of ${machine} does not read a sentence, so a form has each field.`

/** What the owner asked of the row: Enter or ⌘Enter. */
export type SentencePress = "enter" | "customize"

export type PaletteSentenceHandle = {
  /** Enter: creates what shows, or opens the form for what is missing. */
  enter: () => void
  /** ⌘Enter: opens the form with what was read. */
  customize: () => void
}

/** What was read, or the reason that no schedule is there. */
const saidOf = ({ summary, notes, event }: DraftPreview): string =>
  summary ??
  notes.find(({ key }) => key === "missing-trigger")?.text ??
  (event === null ? "No time or event was read." : "No repository was read.")

/** The Mac and the settings, once they are known. No read starts before. */
function useReady(): boolean {
  const client = useQueryClient()
  const [ready, setReady] = React.useState(false)
  React.useEffect(() => {
    let here = true
    void loadNewAutomationDefaults(client).finally(() => {
      if (here) setReady(true)
    })
    return () => {
      here = false
    }
  }, [client])
  return ready
}

export function PaletteSentence({
  ref,
  text,
  earlyRef,
  onFoot,
  onCreated,
  onFailed,
  openForm,
}: {
  ref: React.Ref<PaletteSentenceHandle>
  text: string
  /** A key that came for this text before the row could act on it. */
  earlyRef: React.RefObject<SentencePress | null>
  /** What Enter does now, for the foot of the palette. */
  onFoot: (foot: SentenceFoot) => void
  /** `done`: the field still holds the saved text, so the palette can close. */
  onCreated: (automation: Automation | null, done: boolean) => void
  onFailed: (message: string) => void
  openForm: (start: AutomationFormStart) => void
}) {
  const ready = useReady()
  const made = useNewAutomationDefaults()
  const machine = useAutomationMachines().find(
    ({ runner }) => runner !== null && runner === made.defaults?.runner,
  )
  const { data: settings } = useQuery({
    ...automationSettingsQuery(machine?.key ?? ""),
    enabled: machine !== undefined,
  })
  // A save goes on after the palette closed. Then only its toast is left.
  const here = React.useRef(true)
  React.useEffect(() => {
    here.current = true
    return () => {
      here.current = false
    }
  }, [])
  // The palette fades out over what it just saved, and not over a skeleton.
  const [saved, setSaved] = React.useState<DraftPreview | null>(null)
  const field = useNewAutomationDraft({
    made,
    limits: settings?.limits ?? null,
    madeBy: { kind: "palette" },
    // Enter on a gap opens the form at the field that stops the create.
    openForm: (start) => openForm({ ...start, field: gap ?? start.field }),
    created: (automation, clear) => {
      if (clear) setSaved(field.preview)
      onCreated(automation, clear && here.current)
    },
    failed: (problem) => {
      if (here.current) onFailed(problem)
    },
  })
  const { state, setText } = field
  const preview = field.preview ?? (state.phase === "idle" ? saved : null)
  const reads = made.reads
  const feed = React.useEffectEvent((said: string) => setText(said))
  // The pause in the typing starts the read, as on the page.
  React.useEffect(() => {
    if (ready && reads) feed(text)
  }, [ready, reads, text])

  const message = !ready
    ? null
    : !reads
      ? noReader(macInSentence(made.defaults?.runnerName ?? "the machine"))
      : state.phase === "none"
        ? state.message
        : null
  // The field that stops the create, or undefined when nothing does.
  const gap =
    preview === null || preview.create !== null
      ? undefined
      : preview.refusal === null
        ? preview.gap
        : "trigger"
  const toForm = (at: AutomationFormStart["field"]) =>
    openForm({
      text: text.trim(),
      draft: field.draft,
      field: at,
      defaults: field.defaults,
    })
  const enterNow = () => {
    if (!ready) earlyRef.current = "enter"
    else if (message !== null) toForm(null)
    // It ignores an Enter that comes before the owner can see the row.
    else field.submit()
  }
  React.useImperativeHandle(ref, () => ({
    enter: enterNow,
    customize: () => toForm(null),
  }))
  const replay = React.useEffectEvent((able: boolean) => {
    const press = earlyRef.current
    earlyRef.current = null
    if (press === "customize") toForm(null)
    // With no Mac known yet, the press waits for the next replay.
    else if (press === "enter" && !able) earlyRef.current = press
    else if (press === "enter") enterNow()
  })
  // After the effect that gives the text to the reader.
  React.useEffect(() => {
    replay(ready)
  }, [ready])

  const busy = message === null && preview === null
  const creating = state.phase === "shown" && state.creating
  const enter =
    message !== null
      ? "Open the form"
      : gap === undefined
        ? "Create"
        : preview?.refusal === null
          ? "Fill in the fields"
          : "Change the schedule"
  const status =
    message ??
    (preview === null
      ? "Reading the sentence"
      : `Read: ${preview.name ?? "no name"}. ${saidOf(preview)}`)
  React.useLayoutEffect(() => {
    onFoot({ enter, opensForm: enter !== "Create", busy, creating, status })
  }, [onFoot, enter, busy, creating, status])

  if (message !== null) {
    return (
      <Row icon={<KindTile icon={CalendarClockIcon} look="dashed" />}>
        <Title>New automation</Title>
        <span className="text-pretty text-muted-foreground">{message}</span>
      </Row>
    )
  }
  if (preview === null) return <SentenceSkeleton />
  const problem =
    (state.phase === "shown" ? state.error : null) ?? preview.refusal
  return <Understood preview={preview} problem={problem} />
}

function Row({
  icon,
  children,
}: {
  icon: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <>
      {icon}
      <span className={SENTENCE_LINES}>{children}</span>
    </>
  )
}

function Title({ children }: { children: React.ReactNode }) {
  return <span className="font-medium text-pretty">{children}</span>
}

const Dot = () => (
  <span aria-hidden className="mx-1.5">
    ·
  </span>
)

/**
 * Two lines of what the agent does. The prompt of a suggestion is longer, and
 * it can remove things. So the row says that there is more, and where.
 */
function Prompt({ text }: { text: string }) {
  const [ref, cut] = useIsCut<HTMLSpanElement>()
  return (
    <>
      <span
        ref={ref}
        className="line-clamp-2 wrap-break-word text-muted-foreground"
      >
        {text}
      </span>
      {cut && (
        <span
          data-slot="palette-sentence-more"
          className="text-xs leading-4.5 text-muted-foreground"
        >
          This is the start of a longer prompt. The form shows all of it.
        </span>
      )}
    </>
  )
}

function Understood({
  preview,
  problem,
}: {
  preview: DraftPreview
  problem: string | null
}) {
  const { kind, name, prompt, trigger, event, summary, notes } = preview
  const now = useMinute()
  const reminder = kind === "reminder"
  const next =
    trigger?.kind === "time"
      ? nextTimes(
          preview.next.map(({ at }) => at),
          trigger.rule.timeZone,
          now,
        )
      : null
  return (
    <Row
      icon={
        <KindTile
          icon={
            reminder
              ? BellIcon
              : event === null
                ? CalendarClockIcon
                : EVENT_ICONS[event]
          }
          look={reminder ? "bare" : "tile"}
          className={cn(!reminder && "bg-card")}
        />
      }
    >
      <Title>
        {name === null ? "New automation" : `New automation: ${name}`}
      </Title>
      {prompt !== null && prompt !== name && (
        <Prompt key={prompt} text={prompt} />
      )}
      <span className="text-pretty wrap-break-word text-soft-foreground">
        {reminder && (
          <>
            <span className="text-muted-foreground">Reminder</span>
            <Dot />
          </>
        )}
        {saidOf(preview)}
        {reminder && (
          <>
            <Dot />
            No model runs
          </>
        )}
      </span>
      {next !== null && (
        <span className="text-xs leading-4.5 text-muted-foreground num">
          Next {preview.next[0]?.text}
          {next.later !== null && (
            <>
              <Dot />
              {next.later}
            </>
          )}
        </span>
      )}
      {notes
        // The line of the summary says it.
        .filter(({ key }) => key !== "missing-trigger" || summary !== null)
        .map(({ key, kind: of, text }) => (
          <span
            key={key}
            data-note={of}
            className="text-xs leading-4.5 text-pretty wrap-break-word text-muted-foreground"
          >
            {text}
          </span>
        ))}
      {problem !== null && (
        <span
          data-slot="palette-sentence-problem"
          className="text-pretty text-destructive"
        >
          {problem}
        </span>
      )}
    </Row>
  )
}
