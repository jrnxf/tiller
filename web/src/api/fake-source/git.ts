// The owner's git buttons in the fake source (owner git issue 05 item 5):
// `git.draft`, `git.commit`, `git.push` and `pr.create`, as
// `runner/thread/host.ts` takes them. The draft comes back in the
// `gitDraft` field of the session after a short wait, as a model call does.
// The commit moves the ticked files out of the uncommitted view, the push
// zeroes `ahead`, and the pull request joins the gaps of the thread.
import {
  REFUSAL,
  type Command,
  type GitDraft,
  type PlaceChanges,
  type PlaceFile,
  type Receipt,
} from "@jrnxf/tiller/chat/protocol"

import { runningTurn } from "./reply"

import type { FakeStore, FakeThread } from "./store"

export type OwnerGitCommand = Extract<
  Command,
  { type: "git.draft" | "git.commit" | "git.push" | "pr.create" }
>

/** The time of a fake draft: long enough that the skeleton shows. */
export const FAKE_DRAFT_MS = 700

const TURN_ENDS: Readonly<Record<OwnerGitCommand["type"], string>> = {
  "git.draft": "Draft when it ends.",
  "git.commit": "Commit when it ends.",
  "git.push": "Push when it ends.",
  "pr.create": "Create the pull request when it ends.",
}

/** A new commit id: 40 hex digits from the old one and a count. */
function nextHead(head: string, n: number): string {
  return (n.toString(16) + head).slice(0, 40)
}

/**
 * Sets the changes of the place, and the gap fields of the summary that
 * follow them: the uncommitted counts and the commits to push.
 */
function setChanges(store: FakeStore, thread: FakeThread, next: PlaceChanges) {
  store.setState(thread.id, { changes: next })
  const files = next.uncommitted.files
  store.setGaps(thread.id, {
    uncommitted:
      files.length === 0
        ? null
        : {
            files: files.length,
            added: files.reduce((sum, file) => sum + file.added, 0),
            removed: files.reduce((sum, file) => sum + file.removed, 0),
          },
    toPush:
      (next.ahead ?? 0) === 0 || next.current === undefined
        ? null
        : { commits: next.ahead ?? 0, branch: next.current },
  })
}

/** A file of the branch view whose changes are all committed now. */
function committed(file: PlaceFile): PlaceFile {
  const copy = { ...file }
  delete copy.uncommitted
  return copy
}

function readyDraft(
  command: Extract<OwnerGitCommand, { type: "git.draft" }>,
): GitDraft {
  const base = {
    kind: command.kind,
    command: command.id,
    state: "ready" as const,
    model: "claude-haiku-5-5",
    cut: [],
  }
  if (command.kind === "pr") {
    return {
      ...base,
      title: "Show the split time in each rider's zone",
      body: "The split list read the server zone, so a rider abroad saw the wrong hour.\n\nThe list now formats each time in the zone of the rider.",
      chars: 4210,
    }
  }
  const paths = command.paths ?? []
  return {
    ...base,
    subject:
      paths.length === 1
        ? `Update ${paths[0]}`
        : "Format the split times in the rider's zone",
    body: "The split list read the server zone, so a rider abroad saw the wrong hour.",
    paths,
    chars: 1840,
  }
}

/** An accepted commit or pull request used its draft, as on the runner. */
function dropUsedDraft(
  store: FakeStore,
  thread: FakeThread,
  kind: "commit" | "pr",
) {
  if (thread.state.gitDraft?.kind !== kind) return
  store.setState(thread.id, { gitDraft: undefined })
}

/** Answers one owner git command, or null when the turn check refuses it. */
export function ownerGit(
  store: FakeStore,
  thread: FakeThread,
  command: OwnerGitCommand,
  answer: {
    accepted: (command: Command) => Receipt
    refused: (command: Command, code: string, message: string) => Receipt
  },
): Receipt {
  const busy =
    runningTurn(thread) !== null ||
    thread.state.state === "running" ||
    thread.state.state === "waiting"
  if (busy) {
    return answer.refused(
      command,
      REFUSAL.turnRunning,
      `A turn runs. ${TURN_ENDS[command.type]}`,
    )
  }
  const changes =
    typeof thread.state.changes === "object" ? thread.state.changes : null
  if (command.type === "git.draft") {
    store.setState(thread.id, {
      gitDraft: {
        kind: command.kind,
        command: command.id,
        state: "drafting",
        ...(command.paths === undefined ? {} : { paths: command.paths }),
      },
    })
    // Not in thread.timers: a cancel stops a turn, and a draft is no turn.
    setTimeout(() => {
      if (thread.state.gitDraft?.command !== command.id) return
      store.setState(thread.id, { gitDraft: readyDraft(command) })
    }, FAKE_DRAFT_MS)
    return answer.accepted(command)
  }
  if (changes === null || changes.head === undefined) {
    return answer.refused(
      command,
      REFUSAL.gitFailed,
      "The place of this thread has no branch to commit to.",
    )
  }
  if (command.head !== changes.head) {
    return answer.refused(
      command,
      REFUSAL.headMoved,
      "The branch moved since you looked. Look at the changes again.",
    )
  }
  switch (command.type) {
    case "git.commit": {
      const ticked = new Set(command.paths)
      const left = changes.uncommitted.files.filter((f) => !ticked.has(f.path))
      const next: PlaceChanges = {
        ...changes,
        uncommitted: { ...changes.uncommitted, files: left },
        ...(changes.branch === undefined
          ? {}
          : {
              branch: {
                ...changes.branch,
                commits: (changes.branch.commits ?? 0) + 1,
                files: changes.branch.files.map((file) =>
                  ticked.has(file.path) ? committed(file) : file,
                ),
              },
            }),
        ahead: (changes.ahead ?? 0) + 1,
        head: nextHead(changes.head, (changes.ahead ?? 0) + 1),
      }
      setChanges(store, thread, next)
      dropUsedDraft(store, thread, "commit")
      return answer.accepted(command)
    }
    case "git.push":
      store.setGaps(thread.id, {
        gitWork: {
          state: "known",
          uncommitted: 0,
          unpushed: 0,
          pushed: changes.ahead ?? 0,
        },
      })
      setChanges(store, thread, { ...changes, ahead: 0 })
      return answer.accepted(command)
    case "pr.create": {
      const pulls = thread.gaps.pullRequests ?? []
      const number = 300 + pulls.length
      setChanges(store, thread, { ...changes, ahead: 0 })
      store.setGaps(thread.id, {
        pullRequests: [
          ...pulls,
          {
            number,
            title: command.title,
            state: "open",
            draft: command.draft,
            head: changes.head,
            checks: [],
            fixer: null,
            tries: 0,
            triesLimit: null,
          },
        ],
      })
      dropUsedDraft(store, thread, "pr")
      return answer.accepted(command)
    }
  }
}
