// The sentence field of a screen (automations spec 5.13): the read on a
// machine, and the state of the preview.
import {
  noDraft,
  withEventRepository,
  type AutomationDraft,
  type AutomationDraftAnswer,
} from "@jrnxf/tiller/chat/protocol"
import * as React from "react"

import {
  previewOf,
  type DraftDefaults,
  type DraftPreview,
  type PlaceName,
} from "./automation-draft-view"
import { sentenceReader } from "./automation-machines"
import { answerOfSuggestion, withSuggestionOf } from "./automation-suggestions"
import { ProtocolError } from "./protocol-client"
import { ownZone } from "./receipt-view"
import {
  makeSentenceDraft,
  type SentenceOptions,
  type SentenceState,
} from "./sentence-draft"
import { useClockValue } from "@/lib/clock"

import type { AutomationLimits } from "@shared/automations/limits"

const MINUTE = 60_000
const AWAY_STATUS = new Set([404, 502, 503, 504])

/**
 * Reads a sentence on the machine of a runner. One that does not answer, or
 * that the app is not connected to, counts as away. An event
 * with no repository in the text takes the one of `place`. With no `place`, the
 * preview completes it. A text with the task of a suggestion gets the prompt of
 * that suggestion.
 */
export async function readSentence(
  {
    runner,
    provider,
    place,
    timeZone = ownZone(),
  }: Pick<DraftDefaults, "runner" | "provider" | "place"> & {
    /** The zone of a time with no zone in the text. With none, the device's. */
    timeZone?: string
  },
  text: string,
  signal: AbortSignal,
): Promise<AutomationDraftAnswer> {
  const known = answerOfSuggestion(text, timeZone)
  if (known !== null) return withEventRepository(known, place?.repository)
  try {
    const client = await sentenceReader(runner)
    if (client === null) return noDraft("away")
    const answer = await client.automationDraft(
      { text, timeZone, provider, runner },
      signal,
    )
    return withEventRepository(
      withSuggestionOf(text, answer),
      place?.repository,
    )
  } catch (error) {
    // `fetch` rejects with a TypeError when nothing answers. The bridge of the
    // desktop app answers in place of a source that is down or late. An older
    // source does not have the route. Each other error is an answer that this
    // app cannot read.
    const away =
      error instanceof TypeError ||
      (error instanceof ProtocolError && AWAY_STATUS.has(error.status))
    return noDraft(away ? "away" : "failed")
  }
}

export type SentenceField = {
  state: SentenceState
  /** The shown draft, for the form that Change opens. */
  draft: AutomationDraft | null
  /** The preview of the shown draft, or null in each other phase. */
  preview: DraftPreview | null
  /** `now`: with no pause, for a text that nobody types. */
  setText(text: string, now?: boolean): void
  submit(): void
}

export function useSentenceDraft({
  defaults,
  limits,
  placeName,
  ...options
}: {
  defaults: DraftDefaults
  /**
   * The limits of the owner (`GET /v1/automations/settings`). With null, a
   * rule that breaks one is refused at the save and not before it.
   */
  limits: AutomationLimits | null
  /** The name of a place in the list of the app (`usePlaceName`). */
  placeName: PlaceName
} & Omit<SentenceOptions, "bodyOf">): SentenceField {
  const minute = useClockValue((now) => Math.floor(now / MINUTE))
  const [draft] = React.useState(() => makeSentenceDraft())
  React.useLayoutEffect(() => {
    draft.use({
      ...options,
      bodyOf: (read) =>
        previewOf(read, defaults, { now: new Date(), limits }).create,
    })
  })
  const reader = JSON.stringify([defaults.runner, defaults.provider])
  // Before the paint, so no Enter reaches the draft of the runner before.
  React.useLayoutEffect(() => draft.readBy(reader), [draft, reader])
  React.useEffect(() => () => draft.stop(), [draft])
  const state = React.useSyncExternalStore(draft.subscribe, draft.get)
  const shown = state.phase === "shown" ? state.draft : null
  return {
    state,
    draft: shown,
    preview:
      shown === null
        ? null
        : previewOf(shown, defaults, {
            now: new Date(minute * MINUTE),
            limits,
            placeName,
          }),
    setText: draft.setText,
    submit: draft.submit,
  }
}
