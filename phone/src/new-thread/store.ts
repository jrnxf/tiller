// The thread that the owner is about to start: the choices, the words, and the
// one command that a Send makes.
//
// An answer can be lost on the way back, and iOS can end the app in the middle.
// So the command is in the storage before it goes, and it leaves only with an
// answer. The next Send of the same thread sends it again with its ids, and a
// runner takes each id once.
import {
  branchPickSchema,
  createOrRetry,
  itemOf,
  NO_FOLDER,
  type BranchPick,
  type DraftStore,
  type NewThreadDraft,
  type RepositoryItem,
  type StoragePort,
  type ThreadCreate,
} from "@jrnxf/tiller/chat/client"
import { threadCreateSchema } from "@jrnxf/tiller/chat/protocol"
import { z } from "zod"

import { NO_ANSWER, sendCommandTo, type Failure } from "../thread/send"

import type { OpenMachine } from "../machines/store"

const KEY = "tiller.new-thread.v1"
/** The words are a draft, as the ones of a thread. No thread has this key. */
export const WORDS = "new-thread"
/** The machine fetches the branch before it answers, for at most 30s. */
const LIMIT_MS = 45_000

const byProvider = z.record(z.string(), z.string()).catch({})

/** The last choices of the owner on one machine. */
const picksSchema = z.object({
  /** The folder of the project. An empty one is "No project". */
  folder: z.string().optional().catch(undefined),
  repository: z.string().optional().catch(undefined),
  /** The owner starts threads in a worktree of their own here. */
  worktree: z.boolean().optional().catch(undefined),
  provider: z.string().optional().catch(undefined),
  modes: byProvider,
  models: byProvider,
  efforts: byProvider,
})
export type Picks = z.infer<typeof picksSchema>

const stateSchema = z.object({
  machine: z.string().nullable().catch(null),
  machines: z.record(z.string(), picksSchema).catch({}),
  /** The branch of this one thread. */
  branch: z
    .object({ pick: branchPickSchema, isPicked: z.boolean() })
    .nullable()
    .catch(null),
  /** A command that got no answer. */
  kept: z
    .object({
      machine: z.string(),
      command: threadCreateSchema,
      /** The machine may have it. False: it never left the phone. */
      isUnsure: z.boolean().catch(true),
    })
    .nullable()
    .catch(null),
})
type Stored = z.infer<typeof stateSchema>

export type NewThreadState = Stored & {
  isSending: boolean
  /** Why the last Send started no thread. */
  error: string | null
}

const NO_PICKS: Picks = { modes: {}, models: {}, efforts: {} }

function parse(text: string | null): Stored {
  try {
    return stateSchema.parse(JSON.parse(text ?? "{}"))
  } catch {
    return { machine: null, machines: {}, branch: null, kept: null }
  }
}

/** The project of the last thread on a machine, or null. */
export function pickedItem({
  folder,
  repository,
}: Picks): RepositoryItem | null {
  if (folder === undefined) return null
  return folder === "" ? NO_FOLDER : itemOf(folder, repository)
}

export type SendAnswer =
  | { is: "started"; command: ThreadCreate }
  | { is: "failed"; failure: NonNullable<Failure> }

export type NewThread = ReturnType<typeof createNewThread>

export function createNewThread({
  storage,
  drafts,
  limitMs = LIMIT_MS,
}: {
  storage: StoragePort
  drafts: Pick<DraftStore, "read" | "write">
  limitMs?: number
}) {
  let state: NewThreadState = {
    ...parse(storage.get(KEY)),
    isSending: false,
    error: null,
  }
  const listeners = new Set<() => void>()

  function change(next: Partial<NewThreadState>) {
    state = { ...state, ...next }
    const { machine, machines, branch, kept } = state
    storage.set(KEY, JSON.stringify({ machine, machines, branch, kept }))
    for (const listener of listeners) listener()
  }

  const picksOf = (machine: string) => state.machines[machine] ?? NO_PICKS

  const isDraft = (command: ThreadCreate) =>
    drafts.read(WORDS).text.trim() === command.message.text

  /** A thread that started: its words are not a draft now. */
  function done(command: ThreadCreate, more: Partial<NewThreadState> = {}) {
    if (isDraft(command)) drafts.write(WORDS, { text: "" })
    change({ kept: null, branch: null, error: null, ...more })
    return command
  }

  return {
    state: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    picksOf,
    pickMachine: (machine: string) =>
      change({ machine, branch: null, error: null }),
    pickBranch: (pick: BranchPick) =>
      change({ branch: { pick, isPicked: true }, error: null }),
    pick(machine: string, picks: Partial<Picks>) {
      const old = picksOf(machine)
      const isMoved = "folder" in picks && picks.folder !== old.folder
      change({
        machines: { ...state.machines, [machine]: { ...old, ...picks } },
        error: null,
        // A branch is the branch of one project.
        ...(isMoved ? { branch: null } : {}),
      })
    },
    fail: (error: string | null) => {
      if (state.error !== error) change({ error })
    },

    /**
     * The machine has the thread of a Send whose answer did not come. Gives
     * its command, or null when the owner writes another message by now: that
     * draft stays, with the branch that the owner picked.
     */
    landed(machine: string, has: (thread: string) => boolean) {
      const { kept, isSending } = state
      if (kept === null || isSending || kept.machine !== machine) return null
      if (!has(kept.command.thread)) return null
      if (isDraft(kept.command)) return done(kept.command)
      const { branch } = state
      change({ kept: null, branch: branch?.isPicked === true ? branch : null })
      return null
    },

    /**
     * Starts the thread. Null when nothing went: the last Send still waits for
     * its answer, or the agent is not ready.
     */
    async send(
      machine: OpenMachine,
      name: string,
      draft: NewThreadDraft,
    ): Promise<SendAnswer | null> {
      if (state.isSending) return null
      const kept = state.kept?.machine === machine.key ? state.kept : null
      const command = createOrRetry(kept?.command ?? null, draft)
      if (command === null) return null
      const wasUnsure = kept?.isUnsure === true && kept.command === command
      const { branch } = state
      const isPicked = branch?.isPicked === true
      const old = picksOf(machine.key)
      const { id } = draft.provider
      change({
        isSending: true,
        error: null,
        kept: { machine: machine.key, command, isUnsure: true },
        machine: machine.key,
        // The next try starts from the same place, also when the default
        // changes because this one runs already.
        branch: { pick: draft.pick, isPicked },
        machines: {
          ...state.machines,
          [machine.key]: {
            folder: draft.place.folder ?? "",
            repository: draft.place.repository,
            worktree: isPicked ? draft.pick.worktree : old.worktree,
            provider: id,
            modes:
              draft.mode === null
                ? old.modes
                : { ...old.modes, [id]: draft.mode },
            models: { ...old.models, [id]: draft.model },
            efforts: { ...old.efforts, [id]: draft.effort ?? "" },
          },
        },
      })
      const failure = await sendCommandTo(machine, name, command, limitMs)
      if (failure === null) {
        done(command, { isSending: false })
        return { is: "started", command }
      }
      // The machine may have it from an earlier try. Then only its own refusal,
      // with a code, says that it does not: no connection and a lost pairing
      // say nothing of that try.
      const isUnsure =
        failure.code === NO_ANSWER || (wasUnsure && failure.code === null)
      // A refusal is an answer: this thread does not start, and the runner
      // keeps the refusal for this id.
      const isAnswer = !isUnsure && !failure.isUnsent
      const why =
        failure.code === NO_ANSWER
          ? `No answer from ${name}.`
          : sentence(failure.reason)
      change({
        isSending: false,
        error: isUnsure
          ? `${why} It may have started. Send again: that makes no second thread.`
          : notStarted(failure.reason),
        ...(isAnswer
          ? { kept: null, branch }
          : { kept: { machine: machine.key, command, isUnsure } }),
      })
      return { is: "failed", failure }
    },
  }
}

const sentence = (words: string) => (/[.!?]$/.test(words) ? words : `${words}.`)

export const notStarted = (reason: string) =>
  `Not started. ${sentence(reason)} Your text is kept.`
