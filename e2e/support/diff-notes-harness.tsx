// The page of the diff notes test (e2e/diff-notes.spec.ts). The fake
// service has no thread with a diff step, so the test builds this page: the
// real diff card, gutter, phone sheet, tray and draft store, in a thread
// context, inside a modal dialog that fills the screen as the diff dialog of
// a phone does (notes/diff-surface.tsx). The page records each close of the
// dialog and each draft note.
//
// The web typecheck reads this file (web/tsconfig.json), so it imports the
// web code by relative paths: the alias `@/` of web/ means another folder
// in e2e/.
import { Dialog } from "@base-ui/react/dialog"
import { parseHunks } from "@jrnxf/tiller/chat/client"
import { knownAnchor, type Note } from "@jrnxf/tiller/chat/protocol"
import * as React from "react"
import { createRoot } from "react-dom/client"

import { DiffCard } from "../../web/src/components/notes/diff-card"
import {
  NoteTray,
  useDraftNotes,
} from "../../web/src/components/notes/note-tray"
import { ThreadActionsProvider } from "../../web/src/components/thread/thread-actions"

import type { ProtocolClient } from "../../web/src/api/protocol-client"
import type { DiffPlace } from "../../web/src/components/notes/diff-anchor"

const THREAD = "diff-notes"
const FILE = "src/server/routes.ts"

/** What the test reads from the page. */
export type HarnessState = { closes: number; notes: string[] }

const state: HarnessState = { closes: 0, notes: [] }
Object.assign(window, { harness: state })

// A diff of 60 lines with one changed line in the middle: more rows than
// the screen of a phone holds.
const rows = ["@@ -1,60 +1,60 @@"]
for (let line = 1; line <= 60; line++) {
  if (line === 30) {
    rows.push("-  const limit = 10", "+  const limit = readLimit(request)")
  } else {
    rows.push(` const route${line} = handler(${line})`)
  }
}
const hunks = parseHunks(rows)
const view = {
  path: FILE,
  added: hunks?.added ?? 0,
  removed: hunks?.removed ?? 0,
  lines: hunks?.lines ?? [],
}
const place: DiffPlace = { file: FILE, oldFile: FILE, source: { seq: 1 } }

/** The place of a note, as "<file>:<start>-<end>". */
function placeOf(note: Note): string {
  const on = knownAnchor(note.on)
  if (on?.kind !== "diff") return "other"
  return `${on.file}:${on.start}-${on.end}`
}

function Tray() {
  const notes = useDraftNotes(THREAD)
  React.useEffect(() => {
    state.notes = notes.map((note) => `${placeOf(note)} ${note.text}`)
  }, [notes])
  return <NoteTray notes={notes} placeOf={placeOf} onRemove={() => {}} />
}

function Harness() {
  const [open, setOpen] = React.useState(true)
  return (
    <ThreadActionsProvider client={{} as ProtocolClient} threadId={THREAD}>
      <Dialog.Root
        open={open}
        onOpenChange={(next) => {
          if (!next) state.closes += 1
          setOpen(next)
        }}
      >
        <Dialog.Portal>
          <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/38" />
          <Dialog.Popup
            data-slot="harness-dialog"
            className="fixed inset-0 z-50 flex flex-col overflow-hidden bg-background text-foreground outline-none"
          >
            <div className="flex h-12 shrink-0 items-center gap-2 border-b pr-2 pl-4 text-xs">
              <Dialog.Title className="font-medium">Changes</Dialog.Title>
            </div>
            <div className="relative flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-3">
              <DiffCard
                view={view}
                text={rows.join("\n")}
                file={FILE}
                place={place}
                toggle={false}
                capped={false}
                afterAdd={() => {}}
              />
            </div>
            <div className="flex min-h-12 shrink-0 flex-wrap items-center gap-2.5 border-t py-2 pr-3 pb-3 pl-4 text-xs text-muted-foreground">
              <Tray />
            </div>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </ThreadActionsProvider>
  )
}

const root = document.getElementById("diff-notes-root")
if (root !== null) createRoot(root).render(<Harness />)
