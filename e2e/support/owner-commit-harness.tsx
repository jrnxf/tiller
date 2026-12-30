// The page of the owner commit test (e2e/owner-commit.spec.ts): the real
// commit dialog of the owner's git buttons, with a `send` that records each
// command. A `git.draft` comes back as a ready draft in the session field,
// as the runner sends it, so the dialog fills its message box.
//
// The web typecheck reads this file (web/tsconfig.json), so it imports the
// web code by relative paths: the alias `@/` of web/ means another folder
// in e2e/.
import * as React from "react"
import { createRoot } from "react-dom/client"

import { CommitDialog } from "../../web/src/components/thread/git-dialogs"

import type { ChangedFile } from "@jrnxf/tiller/chat/client"
import type { Command, GitDraft } from "@jrnxf/tiller/chat/protocol"

import type { CommandAnswer } from "../../web/src/api/protocol-client"

/** What the test reads from the page: each command that the dialog sent. */
export type HarnessState = { sent: Command[] }

const state: HarnessState = { sent: [] }
Object.assign(window, { harness: state })

function file(path: string): ChangedFile {
  return {
    path,
    added: 4,
    removed: 1,
    isNew: false,
    isDeleted: false,
    binary: false,
    uncounted: false,
    uncommitted: false,
    unreadable: false,
    unsearchable: false,
    stagedRemoval: false,
  }
}

const files = [
  file("src/splits/format.ts"),
  file("src/splits/list.tsx"),
  file(".env.local"),
  // A file in a folder that git cannot search: git refuses a commit of it.
  { ...file("vendor/keys/zone.txt"), uncounted: true, unsearchable: true },
]

function Harness() {
  const [draft, setDraft] = React.useState<GitDraft | undefined>()
  const [open, setOpen] = React.useState(true)
  const send = React.useCallback(
    async (command: Command): Promise<CommandAnswer> => {
      state.sent.push(command)
      if (command.type === "git.draft") {
        setDraft({
          kind: "commit",
          command: command.id,
          state: "ready",
          subject: "Format the split times in the rider's zone",
          body: "",
          paths: command.paths ?? [],
          model: "claude-haiku-5-5",
        })
      }
      return { command: command.id, state: "accepted" }
    },
    [],
  )
  return (
    <CommitDialog
      open={open}
      onOpenChange={setOpen}
      thread="owner-commit"
      files={files}
      more={0}
      head={"a".repeat(40)}
      draft={draft}
      waits={null}
      send={send}
    />
  )
}

const root = document.getElementById("owner-commit-root")
if (root !== null) createRoot(root).render(<Harness />)
