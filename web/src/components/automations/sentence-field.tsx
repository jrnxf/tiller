// The sentence field of the Automations page (automations spec 5.13 and
// 5.15): the text, the preview under it, and what the owner does with both.
// The screen loads with its own chunk, because the reader brings the words
// of the schedules (cronstrue).
import { noDraft } from "@jrnxf/tiller/chat/protocol"
import { ArrowUpIcon, XIcon } from "lucide-react"
import * as React from "react"

import { FIELD_BOX, HELP } from "./page-layout"
import { useAutomationActs } from "@/api/automation-acts"
import {
  isOfSuggestion,
  suggestionSentence,
  type AutomationSuggestion,
} from "@/api/automation-suggestions"
import { readSentence, useSentenceDraft } from "@/api/use-sentence-draft"
import { AutomationPreview } from "@/components/automation-preview"
import { Button } from "@/components/ui/button"
import { toast } from "@/components/ui/toast"
import { cn } from "@/lib/utils"

import type { Automation } from "@jrnxf/tiller/chat/protocol"
import type { AutomationLimits } from "@platform/automations/limits"

import type { NewAutomationDefaults } from "@/api/automation-defaults"
import type { AutomationFormStart } from "@/api/automation-form-start"

/** A thread list that does not come holds a preview back no longer than this. */
const PLACE_WAIT_MS = 3000

const NO_MAC = "No Mac is paired with this hub. Fill in the fields."

export type SentenceFieldHandle = {
  /** Puts the sentence of a suggestion in the field, and reads it. */
  fill: (suggestion: AutomationSuggestion) => void
  focus: () => void
}

export function SentenceField({
  ref,
  made,
  limits,
  receipt,
  onHolds,
  onText,
  onCreated,
  openForm,
}: {
  ref: React.Ref<SentenceFieldHandle>
  made: NewAutomationDefaults & { settled: boolean }
  limits: AutomationLimits | null
  /** The receipt of the automation that was just made, or null. */
  receipt: React.ReactNode
  /** Whether the field holds a text now. The page keeps it while it does. */
  onHolds: (holds: boolean) => void
  /** The owner starts the next sentence. */
  onText: () => void
  /** `next`: the owner typed the next sentence during the save. */
  onCreated: (automation: Automation, next: boolean) => void
  openForm: (start: AutomationFormStart) => void
}) {
  const { create } = useAutomationActs()
  // A thread that works can change which place the owner used last. The place
  // of a text stays from its read on, so Enter saves what the preview shows.
  const [held, setHeld] = React.useState<NewAutomationDefaults | null>(null)
  const { defaults } = held ?? made
  // Before the threads came, the form picks better ones.
  const shown = held !== null || made.settled ? defaults : null
  // A read that starts before the threads came waits for them: a suggestion
  // needs no model, so its preview would come first and name no repository.
  const newest = React.useRef(made)
  const [place] = React.useState(() => Promise.withResolvers<void>())
  React.useLayoutEffect(() => {
    newest.current = made
    if (made.settled) place.resolve()
  })
  const id = React.useId()
  const box = React.useRef<HTMLTextAreaElement>(null)
  const [text, setText] = React.useState("")
  // A save that failed after the owner typed on. No preview shows it.
  const [failure, setFailure] = React.useState<string | null>(null)

  // A save goes on after the owner left the page. A toast then says a refusal.
  const here = React.useRef(true)
  React.useEffect(() => {
    here.current = true
    return () => {
      here.current = false
    }
  }, [])

  const empty = text.trim() === ""
  const field = useSentenceDraft({
    defaults: {
      runner: "",
      runnerName: "",
      provider: "",
      model: "",
      ...defaults,
      madeBy: { kind: "page" },
    },
    limits,
    read: async (said, signal) => {
      // The newest place, also when the text came in this same moment and
      // `held` still has the one of the text before. The preview puts the
      // repository in.
      const { defaults: now } = made
      if (now === null) return noDraft("away", made.noMac ? NO_MAC : undefined)
      // Before the threads came, the place is not known yet.
      setHeld(made.settled ? made : null)
      const answer = await readSentence(
        made.source,
        { runner: now.runner, provider: now.provider },
        said,
        signal,
      )
      if (answer.state === "none") {
        // Another Mac can answer by now. A newer read has a place of its own.
        if (!signal.aborted) setHeld(null)
      } else if (!made.settled) {
        await Promise.race([
          place.promise,
          new Promise((resolve) => setTimeout(resolve, PLACE_WAIT_MS)),
        ])
        if (!signal.aborted) setHeld(newest.current)
      }
      return answer
    },
    create: async (body) => {
      try {
        return await create(
          isOfSuggestion(body)
            ? { ...body, madeBy: { kind: "suggestion" } }
            : body,
        )
      } catch (error) {
        if (!here.current) {
          toast.add({
            title: `Could not create ${body.name}`,
            description: error instanceof Error ? error.message : String(error),
            timeout: 8000,
          })
        }
        throw error
      }
    },
    openForm: (said, draft) =>
      openForm({ text: said, draft, field: null, defaults: shown }),
    created: (automation, clear) => {
      if (clear) {
        setText("")
        onHolds(false)
        setHeld(null)
        box.current?.focus()
      }
      setFailure(null)
      onCreated(automation, !clear && !empty)
    },
    failed: setFailure,
  })
  const { state, setText: read, submit } = field

  const change = (next: string, now?: boolean) => {
    setText(next)
    onHolds(next !== "")
    // The hook reads no text again that differs only in its spaces.
    if (next.trim() !== text.trim()) setHeld(null)
    if (next.trim() !== "") onText()
    read(next, now)
  }
  React.useImperativeHandle(ref, () => ({
    fill: (suggestion) => {
      change(suggestionSentence(suggestion), true)
      box.current?.focus()
    },
    focus: () => box.current?.focus(),
  }))

  return (
    <section data-panel="new-automation" className="flex flex-col gap-2">
      <label htmlFor={id} className="w-fit text-ui leading-5 font-medium">
        Describe an automation or a reminder
      </label>
      <form
        className={cn(
          FIELD_BOX,
          "transition-colors has-[textarea:focus-visible]:border-ring has-[textarea:focus-visible]:ring-3 has-[textarea:focus-visible]:ring-ring/50",
        )}
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <textarea
          ref={box}
          id={id}
          rows={1}
          value={text}
          autoComplete="off"
          enterKeyHint="go"
          placeholder="every weekday at 9, write my standup"
          aria-describedby={`${id}-help`}
          // A touch screen keeps 16px: iOS zooms the page to a smaller field.
          className="field-sizing-content max-h-48 min-w-0 flex-1 resize-none self-center bg-transparent text-base leading-6 outline-none placeholder:text-muted-foreground/80 pointer-fine:md:text-sm"
          onChange={(event) => change(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key !== "Enter" ||
              event.shiftKey ||
              event.nativeEvent.isComposing
            ) {
              return
            }
            event.preventDefault()
            // A held key must not create what nobody read.
            if (!event.repeat) submit()
          }}
        />
        <Button
          type="submit"
          size="icon-sm"
          aria-label="Read the sentence"
          data-command="read-sentence"
          // oxlint-disable-next-line shadcn/no-restyle -- the round send button of the composers
          className="relative rounded-full after:absolute after:-inset-2"
          // In each other phase the preview has the one primary button.
          disabled={empty || state.phase !== "idle"}
          focusableWhenDisabled
          onClick={({ detail }) => {
            // A press of a key. The next Enter must reach the preview.
            if (detail === 0) box.current?.focus()
          }}
        >
          <ArrowUpIcon />
        </Button>
      </form>
      <p
        id={`${id}-help`}
        className={cn(HELP, (!empty || receipt !== null) && "sr-only")}
      >
        tiller shows what it understood before it makes anything. A cron rule
        works too:{" "}
        <code className="rounded-sm bg-muted px-1 py-0.5 font-mono whitespace-nowrap text-foreground">
          0 9 * * 1-5
        </code>
      </p>
      {failure !== null && (
        <div
          role="alert"
          className="flex items-start gap-2 text-ui leading-5 text-destructive"
        >
          <span className="min-w-0 flex-1 text-pretty">
            The automation before was not saved. {failure}
          </span>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Dismiss"
            data-command="dismiss-failure"
            className="relative after:absolute after:-inset-2.5"
            onClick={() => setFailure(null)}
          >
            <XIcon />
          </Button>
        </div>
      )}
      <AutomationPreview
        className="mt-0.5"
        field={field}
        onChange={(at) =>
          openForm({
            text: text.trim(),
            draft: field.draft,
            field: at,
            defaults: shown,
          })
        }
      />
      {receipt !== null && <div className="mt-0.5">{receipt}</div>}
    </section>
  )
}
