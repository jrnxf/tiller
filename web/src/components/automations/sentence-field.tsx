// The sentence field of the Automations page (automations spec 5.13 and
// 5.15): the text, the preview under it, and what the owner does with both.
// The screen loads with its own chunk, because the reader brings the words
// of the schedules (cronstrue).
import { noDraft } from "@jrnxf/tiller/chat/protocol"
import { useQueryClient } from "@tanstack/react-query"
import { ArrowUpIcon, XIcon } from "lucide-react"
import * as React from "react"

import { FIELD_BOX, HELP } from "./page-layout"
import { createAutomation, writeAutomation } from "@/api/automations"
import { readSentence, useSentenceDraft } from "@/api/use-sentence-draft"
import { AutomationPreview } from "@/components/automation-preview"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

import type { Automation } from "@jrnxf/tiller/chat/protocol"
import type { AutomationLimits } from "@platform/automations/limits"

import type { NewAutomationDefaults } from "@/api/automation-defaults"
import type { AutomationFormStart } from "@/api/automation-form-start"

const NO_MAC = "No Mac is paired with this hub. Fill in the fields."

export type SentenceFieldHandle = {
  /** Puts a sentence in the field, as a suggestion does, and reads it. */
  fill: (sentence: string) => void
  focus: () => void
}

export function SentenceField({
  ref,
  made,
  limits,
  receipt,
  onText,
  onCreated,
  openForm,
}: {
  ref: React.Ref<SentenceFieldHandle>
  made: NewAutomationDefaults
  limits: AutomationLimits | null
  /** The receipt of the automation that was just made, or null. */
  receipt: React.ReactNode
  /** The owner starts the next sentence. */
  onText: () => void
  onCreated: (automation: Automation) => void
  openForm: (start: AutomationFormStart) => void
}) {
  const client = useQueryClient()
  const { defaults, source, noMac } = made
  const id = React.useId()
  const box = React.useRef<HTMLTextAreaElement>(null)
  const [text, setText] = React.useState("")
  // The text came from a suggestion, and the owner did not empty it since.
  const [suggested, setSuggested] = React.useState(false)
  // A save that failed after the owner typed on. No preview shows it.
  const [failure, setFailure] = React.useState<string | null>(null)

  const field = useSentenceDraft({
    defaults: {
      runner: "",
      runnerName: "",
      provider: "",
      model: "",
      ...defaults,
      madeBy: { kind: suggested ? "suggestion" : "page" },
    },
    limits,
    read: (said, signal) =>
      defaults === null
        ? Promise.resolve(noDraft("away", noMac ? NO_MAC : undefined))
        : readSentence(source, defaults, said, signal),
    create: (body) => writeAutomation(client, () => createAutomation(body)),
    openForm: (said, draft) => openForm({ text: said, draft, field: null }),
    created: (automation, clear) => {
      if (clear) {
        setText("")
        setSuggested(false)
        box.current?.focus()
      }
      setFailure(null)
      onCreated(automation)
    },
    failed: setFailure,
  })
  const { state, setText: read, submit } = field

  const change = (next: string) => {
    setText(next)
    if (next.trim() === "") setSuggested(false)
    else onText()
    read(next)
  }
  React.useImperativeHandle(ref, () => ({
    fill: (sentence) => {
      change(sentence)
      setSuggested(true)
      box.current?.focus()
    },
    focus: () => box.current?.focus(),
  }))

  const empty = text.trim() === ""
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
          // While a preview shows, its own button is the one that creates.
          disabled={
            empty || state.phase === "reading" || state.phase === "shown"
          }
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
          openForm({ text: text.trim(), draft: field.draft, field: at })
        }
      />
      {receipt !== null && <div className="mt-0.5">{receipt}</div>}
    </section>
  )
}
