// The sentence of a new automation on a screen with no thread (automations
// spec 5.13): the Automations page and the palette. Both take the same
// defaults and read through the same call, so one sentence gives one answer.
import { noDraft } from "@jrnxf/tiller/chat/protocol"
import * as React from "react"

import { useAutomationActs } from "@/api/automation-acts"
import { isOfSuggestion } from "@/api/automation-suggestions"
import {
  readSentence,
  useSentenceDraft,
  type SentenceField,
} from "@/api/use-sentence-draft"
import { usePlaceName } from "@/app/thread-list"
import { toast } from "@/components/ui/toast"

import type { Automation, AutomationMaker } from "@jrnxf/tiller/chat/protocol"
import type { AutomationLimits } from "@shared/automations/limits"

import type { NewAutomationDefaults } from "@/api/automation-defaults"
import type { AutomationFormStart } from "@/api/automation-form-start"

/** A thread list that does not come holds a preview back no longer than this. */
const PLACE_WAIT_MS = 3000

const NO_MAC = "No machine is connected to this app. Fill in the fields."

export type NewAutomationDraft = SentenceField & {
  /** What the preview takes where the text names nothing, for the form. */
  defaults: NewAutomationDefaults["defaults"]
}

export function useNewAutomationDraft({
  made,
  limits,
  madeBy,
  openForm,
  created,
  failed,
}: {
  made: NewAutomationDefaults & { settled: boolean }
  limits: AutomationLimits | null
  /** The screen. A text with the task of a suggestion names that one. */
  madeBy: AutomationMaker
  openForm: (start: AutomationFormStart) => void
  /** See `SentenceOptions`. */
  created: (automation: Automation | null, clear: boolean) => void
  failed: (message: string) => void
}): NewAutomationDraft {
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

  // A save goes on after the owner left the screen. A toast then says a
  // refusal.
  const here = React.useRef(true)
  React.useEffect(() => {
    here.current = true
    return () => {
      here.current = false
    }
  }, [])

  const placeName = usePlaceName()
  const field = useSentenceDraft({
    placeName,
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
      // The newest place, also when the text came in this same moment and
      // `held` still has the one of the text before. The preview puts the
      // repository in.
      const { defaults: now } = made
      if (now === null) return noDraft("away", made.noMac ? NO_MAC : undefined)
      // Before the threads came, the place is not known yet.
      setHeld(made.settled ? made : null)
      const answer = await readSentence(
        { runner: now.runner, provider: now.provider },
        said,
        signal,
      )
      if (answer.state === "none") {
        // Another machine can answer by now. A newer read has a place of its own.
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
          (held ?? newest.current).defaults?.runner ?? null,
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
    setText: (next, now) => {
      // The hook reads no text again that differs only in its spaces.
      if (next.trim() !== text.current) setHeld(null)
      text.current = next.trim()
      field.setText(next, now)
    },
  }
}
