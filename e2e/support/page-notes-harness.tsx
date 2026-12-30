// The page of the page notes test (e2e/page-notes.spec.ts). No screen of
// the web build shows an agent page in a thread yet, so the test builds this
// page: the real page frame, note popover, tray and draft store, in a thread
// context, with a stand-in composer form. The form counts each send.
//
// The web typecheck reads this file (web/tsconfig.json), so it imports the
// web code by relative paths: the alias `@/` of web/ means another folder
// in e2e/.
import { knownAnchor, type Note } from "@jrnxf/tiller/chat/protocol"
import { createRoot } from "react-dom/client"

import {
  NoteTray,
  useDraftNotes,
} from "../../web/src/components/notes/note-tray"
import { PageFrame } from "../../web/src/components/notes/page-frame"
import {
  ThreadActionsProvider,
  useThreadActions,
} from "../../web/src/components/thread/thread-actions"

import type { ProtocolClient } from "../../web/src/api/protocol-client"

const THREAD = "page-notes"

/** What the test reads from the page. */
export type HarnessState = { sends: number }

const state: HarnessState = { sends: 0 }
Object.assign(window, { harness: state })

// Two elements with the same 60k data attributes, about 1 MB of HTML each. A
// layer that tries each one as a selector reads the whole document for
// each, so a pick costs more than the 15s of an expect, and the app freezes
// with the frame.
const wide = Array.from({ length: 60_000 }, (_, index) => `data-w${index}="w"`)
const wideDiv = `<div ${wide.join(" ")}>Wide</div>`

// An agent page with an id, a stable data attribute and a plain path. It
// also clobbers the DOM with no script: each named control of the form
// hides a property of the form, and the named image hides
// `document.getSelection`.
const agentPage = [
  "<!doctype html><html><head><title>May report</title></head><body>",
  '<h1 id="title">May report</h1>',
  '<p data-part="total">Here is the total of May: 1,204 orders.</p>',
  '<form><input name="parentElement"><input name="children">',
  '<input name="textContent"><label>Card holder</label></form>',
  '<img name="getSelection" alt="">',
  "<ul><li>North</li><li>South</li></ul>",
  wideDiv,
  wideDiv,
  "</body></html>",
].join("")

/** The place of a note, as the test reads it from the chip. */
function placeOf(note: Note): string {
  const on = knownAnchor(note.on)
  if (on?.kind !== "page") return "other"
  return [on.selector, on.quote ?? on.label ?? ""].join(" | ")
}

function Composer() {
  const actions = useThreadActions()
  const notes = useDraftNotes(THREAD)
  return (
    <form
      className="flex flex-col gap-2 rounded-md border p-2"
      onSubmit={(event) => {
        event.preventDefault()
        state.sends += 1
      }}
    >
      <NoteTray notes={notes} placeOf={placeOf} onRemove={() => undefined} />
      <div
        ref={actions?.field}
        data-slot="composer-field"
        contentEditable
        suppressContentEditableWarning
        className="min-h-9 rounded border px-2 py-1 text-sm"
      />
      <button type="submit" data-slot="send" className="self-end text-sm">
        Send
      </button>
    </form>
  )
}

function Harness() {
  return (
    <ThreadActionsProvider client={{} as ProtocolClient} threadId={THREAD}>
      <main className="flex flex-col gap-3 p-4">
        {/* oxlint-disable-next-line shadcn/no-inline-styles -- Tailwind does not scan e2e/, so a class such as h-72 is not in the CSS the harness loads */}
        <div style={{ display: "grid", height: 288 }}>
          <PageFrame
            html={agentPage}
            title="May report"
            page={{ attachment: "att_report" }}
          />
        </div>
        <Composer />
      </main>
    </ThreadActionsProvider>
  )
}

const root = document.getElementById("page-notes-root")
if (root !== null) createRoot(root).render(<Harness />)
