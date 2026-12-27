// The sentence of a new automation on a screen with no thread (automations
// spec 5.13): the Automations page and the palette. Both take the same
// defaults and read through the same call, so one sentence gives one answer.
import { noDraft } from "@jrnxf/tiller/chat/protocol"
import * as React from "react"

import { useAutomationActs } from "@/api/automation-acts"
import {
  readSentence,
  useSentenceDraft,
  type SentenceField,
} from "@/api/use-sentence-draft"
import { toast } from "@/components/ui/toast"

import type {
  Automation,
  AutomationDraft,
  AutomationMaker,
} from "@jrnxf/tiller/chat/protocol"
import type { AutomationLimits } from "@platform/automations/limits"

import type { NewAutomationDefaults } from "@/api/automation-defaults"
import type { AutomationFormStart } from "@/api/automation-form-start"

const NO_MAC = "No Mac is paired with this hub. Fill in the fields."

export type NewAutomationDraft = SentenceField & {
  /** What the preview takes where the text names nothing, for the form. */
  defaults: NewAutomationDefaults["defaults"]
}

export function useNewAutomationDraft({
  made,
  limits,
  madeBy,
  withDraft = (draft) => draft,
  openForm,
  created,
  failed,
}: {
  made: NewAutomationDefaults & { settled: boolean }
  limits: AutomationLimits | null
  madeBy: AutomationMaker
  /** Changes what was read, before it shows. */
  withDraft?: (draft: AutomationDraft) => AutomationDraft
  openForm: (start: AutomationFormStart) => void
  /** See `SentenceOptions`. */
  created: (automation: Automation, clear: boolean) => void
  failed: (message: string) => void
}): NewAutomationDraft {
  const { create } = useAutomationActs()
  // A thread that works can change which place the owner used last. The place
  // of a text stays from its read on, so Enter saves what the preview shows.
  const [held, setHeld] = React.useState<NewAutomationDefaults | null>(null)
  const { defaults, source, noMac } = held ?? made
  // Before the threads came, the form picks better ones.
  const shown = held !== null || made.settled ? defaults : null

  // A save goes on after the owner left the screen. A toast then says a
  // refusal.
  const here = React.useRef(true)
  React.useEffect(() => {
    here.current = true
    return () => {
      here.current = false
    }
  }, [])

  const field = useSentenceDraft({
    defaults: {
      runner: "",
      runnerName: "",
      provider: "",
      model: "",
      ...defaults,
      madeBy,
    },
    limits,
    read: async (said, signal) => {
      if (defaults === null) return noDraft("away", noMac ? NO_MAC : undefined)
      // Before the threads came, the place is not known yet.
      setHeld(made.settled ? made : null)
      const answer = await readSentence(source, defaults, said, signal)
      if (answer.state === "none") {
        // Another Mac can answer by now. A newer read has a place of its own.
        if (!signal.aborted) setHeld(null)
        return answer
      }
      return { ...answer, draft: withDraft(answer.draft) }
    },
    create: async (body) => {
      try {
        return await create(body)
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
    openForm: (text, draft) =>
      openForm({ text, draft, field: null, defaults: shown }),
    created: (automation, clear) => {
      if (clear) setHeld(null)
      created(automation, clear)
    },
    failed,
  })
  const text = React.useRef("")
  return {
    ...field,
    defaults: shown,
    setText: (next) => {
      // The hook reads no text again that differs only in its spaces.
      if (next.trim() !== text.current) setHeld(null)
      text.current = next.trim()
      field.setText(next)
    },
  }
}
