// The thread that the owner is about to start: the choices, the words, and the
// one command that a Send makes.
//
// The command goes through the outbox of its machine. That keeps it with its
// ids until an answer comes, also over a restart, and a runner takes each id
// once. So this file keeps no copy of it, and the draft lets the words go when
// the outbox has them.
import {
  branchPickSchema,
  CannotWait,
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
import { z } from "zod"

import { wordsAfter } from "../thread/words-after"

import type { FolderBranch } from "@jrnxf/tiller/chat/protocol"

import type { OpenMachine } from "../machines/store"

const KEY = "tiller.new-thread.v1"
/** The words are a draft, as the ones of a thread. No thread has this key. */
export const WORDS = "new-thread"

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
    return { machine: null, machines: {}, branch: null }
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
  /** This phone sends it when the machine answers. */
  | { is: "waiting"; command: ThreadCreate }
  /** `branch`: the one of the folder now, when it is the reason. */
  | { is: "failed"; branch?: FolderBranch | null }

export type NewThread = ReturnType<typeof createNewThread>

export function createNewThread({
  storage,
  drafts,
}: {
  storage: StoragePort
  drafts: Pick<DraftStore, "read" | "write">
}) {
  let state: NewThreadState = {
    ...parse(storage.get(KEY)),
    isSending: false,
    error: null,
  }
  const listeners = new Set<() => void>()

  function change(next: Partial<NewThreadState>) {
    state = { ...state, ...next }
    const { machine, machines, branch } = state
    try {
      storage.set(KEY, JSON.stringify({ machine, machines, branch }))
    } catch {
      // A full storage costs the choices after a restart, and no Send.
    }
    for (const listener of listeners) listener()
  }

  const picksOf = (machine: string) => state.machines[machine] ?? NO_PICKS

  /** The words are in the outbox now, so they are not a draft. */
  function letGo(words: string) {
    if (drafts.read(WORDS).text.trim() !== words) return
    drafts.write(WORDS, { text: "" })
  }
  /** The words of a thread that did not start stand before newer ones. */
  function giveBack(words: string) {
    const { text } = drafts.read(WORDS)
    if (text.trim() !== words)
      drafts.write(WORDS, { text: wordsAfter(words, text) })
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
    /** The owner removed the machine: its folders and choices go. */
    forget(machine: string) {
      const { [machine]: _gone, ...machines } = state.machines
      change({
        machines,
        ...(state.machine === machine && {
          machine: null,
          branch: null,
          error: null,
        }),
      })
    },
    fail: (error: string | null) => {
      if (state.error !== error) change({ error })
    },

    /**
     * Starts the thread. Null when nothing went: the last Send still runs, or
     * the agent is not ready.
     */
    async send(
      machine: OpenMachine,
      name: string,
      draft: NewThreadDraft,
    ): Promise<SendAnswer | null> {
      if (state.isSending) return null
      const command = createOrRetry(null, draft)
      if (command === null) return null
      const { branch } = state
      const isPicked = branch?.isPicked === true
      const old = picksOf(machine.key)
      const { id } = draft.provider
      change({
        isSending: true,
        error: null,
        machine: machine.key,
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
      const { outbox, runner } = machine
      const words = command.message.text
      let hasLeft = false
      const look = () => {
        const row = outbox.snapshot().rows.find((one) => one.id === command.id)
        if (row === undefined) return
        if (row.starts > 0) hasLeft = true
        if (row.unsaved !== true) letGo(words)
      }
      const stop = outbox.subscribe(look)
      const failed = (error: string): SendAnswer => {
        giveBack(words)
        change({ error })
        return { is: "failed" }
      }
      // This phone lost its pairing in the middle, and the outbox with it.
      const lost = () =>
        failed(
          hasLeft
            ? `No answer from ${name}. The thread may have started. Look on ${name} before you send it again.`
            : notStarted(`This phone is not connected to ${name} any more.`),
        )
      try {
        const answer = await outbox.send({ kind: "command", command }, runner)
        if (answer.state === "refused") {
          const { message, branch: now } = answer.reason
          return {
            ...failed(notStarted(message)),
            ...(now === undefined ? {} : { branch: now }),
          }
        }
        const { rows, ended } = outbox.snapshot()
        const isKept =
          ended.has(command.id) ||
          rows.some(({ id: row }) => row === command.id)
        if (answer.state === "waiting" && !isKept) return lost()
        letGo(words)
        change({ branch: null })
        return {
          is: answer.state === "accepted" ? "started" : "waiting",
          command,
        }
      } catch (error) {
        if (error instanceof CannotWait) return lost()
        return failed(
          notStarted(
            error instanceof Error ? error.message : "It did not work.",
          ),
        )
      } finally {
        stop()
        change({ isSending: false })
      }
    },
  }
}

const sentence = (words: string) => (/[.!?]$/.test(words) ? words : `${words}.`)

export const notStarted = (reason: string) =>
  `Not started. ${sentence(reason)} Your text is kept.`
