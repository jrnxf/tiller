// The Automations page (automations spec 5.15), with the stable id
// `automations`: the sentence field, the suggestions and the list. It loads
// with its own chunk, because the field reads a schedule in words (cronstrue).
import { useQuery } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import * as React from "react"

import { useNewAutomationDefaults } from "@/api/automation-defaults"
import {
  suggestionDraft,
  suggestionSentence,
  type AutomationSuggestion,
} from "@/api/automation-suggestions"
import { macInSentence } from "@/api/automation-summary"
import {
  automationSettingsQuery,
  awayWords,
  MACHINE_WAIT_MS,
  NO_MACHINE,
  partOf,
  useAutomations,
  type JoinedAutomations,
} from "@/api/automations"
import { ownZone } from "@/api/receipt-view"
import {
  AutomationList,
  countWords,
} from "@/components/automations/automation-list"
import { CreatedReceipt } from "@/components/automations/created-receipt"
import {
  AutomationsBodySkeleton,
  AutomationsFrame,
} from "@/components/automations/page-frame"
import { PAGE_COLUMN, PAGE_SCROLL } from "@/components/automations/page-layout"
import {
  SentenceField,
  type SentenceFieldHandle,
} from "@/components/automations/sentence-field"
import { SuggestionGrid } from "@/components/automations/suggestion-grid"
import { usePageActs } from "@/components/automations/use-page-acts"
import { Button } from "@/components/ui/button"
import { useLate } from "@/hooks/use-late"
import { scrollMotion } from "@/hooks/use-media-query"

import type { AutomationFormStart } from "@/api/automation-form-start"

export function AutomationsScreen() {
  const joined = useAutomations()
  const { parts, automations, pending } = joined
  const late = useLate(MACHINE_WAIT_MS)
  // Each machine has a limit of its own, so a joined count has none.
  const [only, second] = parts
  const single = second === undefined ? only?.machine.key : undefined
  const { data: settings } = useQuery({
    ...automationSettingsQuery(single ?? ""),
    enabled: single !== undefined,
  })
  const limit = (single !== undefined && settings?.limits.active) || null
  if (parts.length === 0) {
    return (
      <AutomationsFrame>
        <p
          data-panel="automations-no-machine"
          className="px-6 py-5 text-ui leading-5 text-pretty text-muted-foreground max-md:px-4"
        >
          {NO_MACHINE}
        </p>
      </AutomationsFrame>
    )
  }
  // The first answer of each machine comes before the list, so no row moves. A
  // machine that is late gets a line, and the others show.
  const some = parts.some((part) => part.automations !== undefined)
  if (pending && !(late && some)) {
    return (
      <AutomationsFrame busy>
        <AutomationsBodySkeleton />
      </AutomationsFrame>
    )
  }
  if (parts.every((part) => part.automations === undefined)) {
    // No copy, so no line names a time.
    return (
      <AutomationsFrame>
        <div
          role="alert"
          className="px-6 py-5 text-ui leading-5 text-pretty text-destructive max-md:px-4"
        >
          {parts.map((part) => (
            <p key={part.machine.key}>{awayWords(part, 0).news}</p>
          ))}
        </div>
      </AutomationsFrame>
    )
  }
  return (
    <AutomationsFrame line={countWords(automations, limit)}>
      <Body joined={joined} limit={limit} />
    </AutomationsFrame>
  )
}

function Body({
  joined,
  limit,
}: {
  joined: JoinedAutomations
  /** The most active automations, or null for none that fits the list. */
  limit: number | null
}) {
  const { automations } = joined
  const navigate = useNavigate()
  const made = useNewAutomationDefaults()
  // A sentence makes an automation on the machine that reads it.
  const reader = joined.parts.find(
    ({ machine }) =>
      machine.runner !== null && machine.runner === made.defaults?.runner,
  )?.machine
  const { data: settings } = useQuery({
    ...automationSettingsQuery(reader?.key ?? ""),
    enabled: reader !== undefined,
  })
  const list = React.useRef<HTMLHeadingElement>(null)
  const deleted = React.useRef<string | null>(null)
  const acts = usePageActs((id) => {
    deleted.current = id
  })
  // The row leaves with the button that had the focus, so the list takes it.
  React.useLayoutEffect(() => {
    const id = deleted.current
    if (id === null || automations.some((one) => one.id === id)) return
    deleted.current = null
    if (document.activeElement === document.body) {
      list.current?.focus({ preventScroll: true })
    }
  }, [automations])
  const field = React.useRef<SentenceFieldHandle>(null)
  const scroll = React.useRef<HTMLDivElement>(null)
  // The automation whose receipt shows, and each one of this visit.
  const [created, setCreated] = React.useState<string | null>(null)
  const [fresh, setFresh] = React.useState<ReadonlySet<string>>(new Set())
  // A Mac that goes offline can leave one whose agent reads no sentence. The
  // text of the owner and the receipt stay then.
  const [holds, setHolds] = React.useState(false)
  const shown = automations.find(({ id }) => id === created)
  const home = shown === undefined ? null : partOf(joined, shown.id)

  const openForm = (start?: AutomationFormStart) =>
    void navigate({
      to: "/automations/new",
      ...(start !== undefined && { state: { automationForm: start } }),
    })
  const pick = (suggestion: AutomationSuggestion) => {
    if (field.current === null) {
      openForm({
        text: suggestionSentence(suggestion),
        draft: suggestionDraft(suggestion, ownZone()),
        field: null,
      })
      return
    }
    field.current.fill(suggestion)
    scroll.current?.scrollTo({ top: 0, behavior: scrollMotion() })
  }
  return (
    <div ref={scroll} className={PAGE_SCROLL}>
      <div className={PAGE_COLUMN}>
        {/* Always here, as a screen reader says only what changes in it. */}
        <p role="status" className="sr-only">
          {shown !== undefined && `Created: ${shown.name}`}
        </p>
        {made.reads || holds || shown !== undefined ? (
          <SentenceField
            ref={field}
            made={made}
            limits={settings?.limits ?? null}
            receipt={
              shown === undefined ? null : (
                <CreatedReceipt
                  key={shown.id}
                  automation={shown}
                  machine={home?.machine.name ?? "The machine"}
                  acts={acts}
                  away={home?.away ?? true}
                  onDismiss={() => {
                    setCreated(null)
                    field.current?.focus()
                  }}
                />
              )
            }
            onHolds={setHolds}
            onText={() => setCreated(null)}
            onCreated={(automation, next) => {
              // The list shows one that waits.
              if (automation === null) return
              const { id } = automation
              setCreated(next ? null : id)
              setFresh((held) => new Set(held).add(id))
            }}
            openForm={openForm}
          />
        ) : (
          <section
            data-panel="new-automation"
            className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2"
          >
            <p className="min-w-0 text-ui leading-5 text-pretty text-muted-foreground">
              The agent of{" "}
              {macInSentence(made.defaults?.runnerName ?? "the machine")} does
              not read a sentence, so a form has each field.
            </p>
            <Button
              size="sm"
              data-command="new-automation"
              className="ml-auto max-md:h-11 pointer-coarse:h-11"
              onClick={() => openForm()}
            >
              New automation
            </Button>
          </section>
        )}
        <SuggestionGrid
          automations={automations}
          onPick={pick}
          onBlank={() => openForm()}
        />
        <AutomationList
          heading={list}
          joined={joined}
          limit={limit}
          fresh={fresh}
          acts={acts}
        />
      </div>
    </div>
  )
}
