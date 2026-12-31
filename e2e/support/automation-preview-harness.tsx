// The page of the automation preview test (e2e/automation-preview.spec.ts):
// the real preview under a plain field, with the state of the real hook. The
// read goes to the fake reader of the dev build, so the words of a sentence
// pick the answer. `create` records each body.
//
// The web typecheck reads this file (web/tsconfig.json), so it imports the
// web code by relative paths: the alias `@/` of web/ means another folder
// in e2e/.
import { repositoryLabel } from "@jrnxf/tiller/chat/client"
import {
  noDraft,
  type Automation,
  type AutomationCreate,
} from "@jrnxf/tiller/chat/protocol"
import * as React from "react"
import { createRoot } from "react-dom/client"

import { automationDraftModule } from "../../web/src/api/fake-source/automation-draft"
import { useSentenceDraft } from "../../web/src/api/use-sentence-draft"
import { AutomationPreview } from "../../web/src/components/automation-preview"

import type { FakeStore } from "../../web/src/api/fake-source/store"

/** What the test reads: each body that was created, and each form it opened. */
export type HarnessState = { created: AutomationCreate[]; opened: string[] }

const state: HarnessState = { created: [], opened: [] }
Object.assign(window, { harness: state })

const defaults = {
  runner: "runner-fake-01",
  runnerName: "Studio Mac",
  provider: "claude",
  model: "",
  madeBy: { kind: "page" as const },
}
const limits = { minGapMs: 3_600_000, runsPerDay: 24, active: 20 }

async function read(text: string, signal: AbortSignal) {
  const url = new URL("http://source.invalid/v1/automations/draft")
  const request = new Request(url, {
    method: "POST",
    body: JSON.stringify({
      text,
      timeZone: "Europe/Paris",
      provider: "claude",
    }),
    signal,
  })
  // The module keeps nothing, so it reads no store.
  const answer = await automationDraftModule.handle(
    request,
    url,
    {} as FakeStore,
  )
  return answer === null ? noDraft("failed") : answer.json()
}

function Harness() {
  const [text, setText] = React.useState("")
  const field = useSentenceDraft({
    defaults,
    limits,
    placeName: repositoryLabel,
    read,
    create: async (body) => {
      state.created.push(body)
      return { id: "made" } as Automation
    },
    created: (_made, clear) => {
      if (clear) setText("")
    },
    failed: () => {},
    openForm: () => state.opened.push("form"),
  })
  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-3 p-4">
      <input
        aria-label="Describe an automation or a reminder"
        placeholder="Describe an automation or a reminder"
        className="h-11 w-full rounded-xl border bg-card px-3.5 text-base outline-none focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm"
        value={text}
        onChange={(event) => {
          setText(event.target.value)
          field.setText(event.target.value)
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.repeat) field.submit()
        }}
      />
      <AutomationPreview
        field={field}
        onChange={(at) => state.opened.push(at ?? "form")}
      />
    </main>
  )
}

const root = document.getElementById("automation-preview-root")
if (root !== null) createRoot(root).render(<Harness />)
