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
import { automationSettingsQuery, automationsQuery } from "@/api/automations"
import { ownZone } from "@/api/receipt-view"
import {
  AutomationList,
  countWords,
} from "@/components/automations/automation-list"
import { CreatedReceipt } from "@/components/automations/created-receipt"
import { AutomationsNoHub } from "@/components/automations/no-hub"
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
import { scrollMotion } from "@/hooks/use-media-query"

import type { Automation } from "@jrnxf/tiller/chat/protocol"
import type { AutomationLimits } from "@platform/automations/limits"

import type { AutomationFormStart } from "@/api/automation-form-start"

export function AutomationsScreen() {
  const { data, isError, errorUpdatedAt, dataUpdatedAt } =
    useQuery(automationsQuery())
  const { data: settings } = useQuery({
    ...automationSettingsQuery,
    enabled: data !== undefined && data !== null,
  })
  const limits = settings?.limits ?? null
  if (data === null) {
    return (
      <AutomationsFrame>
        <AutomationsNoHub />
      </AutomationsFrame>
    )
  }
  if (data === undefined) {
    // `isError` falls back while the next try runs, `errorUpdatedAt` stays.
    const failed = isError || errorUpdatedAt > 0
    return (
      <AutomationsFrame busy={!failed}>
        {failed ? (
          <p
            role="alert"
            className="px-6 py-5 text-ui leading-5 text-pretty text-destructive max-md:px-4"
          >
            The hub did not give the automations. The page tries again.
          </p>
        ) : (
          <AutomationsBodySkeleton />
        )}
      </AutomationsFrame>
    )
  }
  return (
    <AutomationsFrame line={countWords(data, limits?.active ?? null)}>
      <Body
        automations={data}
        limits={limits}
        away={errorUpdatedAt > dataUpdatedAt}
      />
    </AutomationsFrame>
  )
}

function Body({
  automations,
  limits,
  away,
}: {
  automations: readonly Automation[]
  limits: AutomationLimits | null
  away: boolean
}) {
  const navigate = useNavigate()
  const made = useNewAutomationDefaults()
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
        {made.reads || holds || shown !== undefined ? (
          <SentenceField
            ref={field}
            made={made}
            limits={limits}
            receipt={
              shown === undefined ? null : (
                <CreatedReceipt
                  key={shown.id}
                  automation={shown}
                  runnerName={made.runnerName(shown.runner)}
                  acts={acts}
                  away={away}
                  onDismiss={() => {
                    setCreated(null)
                    field.current?.focus()
                  }}
                />
              )
            }
            onHolds={setHolds}
            onText={() => setCreated(null)}
            onCreated={({ id }, next) => {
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
              The agent of this Mac does not read a sentence, so a form has each
              field.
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
          automations={automations}
          limit={limits?.active ?? null}
          fresh={fresh}
          acts={acts}
          away={away}
        />
      </div>
    </div>
  )
}
