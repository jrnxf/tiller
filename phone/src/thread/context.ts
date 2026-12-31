import { createContext, use, useState } from "react"

import type { ThreadRow } from "@jrnxf/tiller/chat/client"
import type { Command } from "@jrnxf/tiller/chat/protocol"

import type { HomeMachine } from "../home/rows"
import type { MachineReads } from "../machines/client"
import type { Failure } from "./send"

/** How long a card must stand still before a button of it answers. */
const STILL_MS = 500

/**
 * New text can move a card under a finger that is on its way down. So a card
 * that came, moved or changed takes no answer for a moment (as on Home).
 */
export type Still = {
  /** `what`: the thing that is new, so an effect can name it. */
  moved(what?: unknown): void
  isOpen(): boolean
}

export function createStill(now: () => number = Date.now): Still {
  let closedUntil = now() + STILL_MS
  return {
    moved: () => {
      closedUntil = now() + STILL_MS
    },
    isOpen: () => now() >= closedUntil,
  }
}

/** The door from the composer to the open question. */
export type Asking = {
  /** Gives the words to the question. */
  say(text: string): void
  /** The question that listens. The answer ends it. */
  listen(answer: (text: string) => void): () => void
}

export function createAsking(): Asking {
  let answer: ((text: string) => void) | null = null
  return {
    say: (text) => answer?.(text),
    listen: (next) => {
      answer = next
      return () => {
        if (answer === next) answer = null
      }
    },
  }
}

/** What the parts of an open thread need, next to their own turn. */
export type ThreadParts = {
  machine: HomeMachine
  thread: string
  reads: MachineReads
  /** The threads of the machine by id, for the cards of child threads. */
  summaries: ReadonlyMap<string, ThreadRow>
  /**
   * What is open, by its key. The list takes the views of a turn away when it
   * is far from the screen, and it must come back as the owner left it.
   */
  opened: Map<string, unknown>
  /** The guard of the buttons that answer for the owner. */
  still: Still
  /** The open question takes the words of the composer as its answer. */
  asking: Asking
  openThread: (id: string) => void
  run: (command: Command) => Promise<Failure>
  /** Puts the words of a stopped message in the composer. */
  edit: (message: string) => void
}

const Context = createContext<ThreadParts | null>(null)

export const ThreadPartsProvider = Context

export function useThreadParts(): ThreadParts {
  const parts = use(Context)
  if (parts === null) throw new Error("This part belongs in a thread.")
  return parts
}

/** A state that lives as long as the open thread, and not as its view. */
export function useKept<T>(key: string, initial: T): [T, (next: T) => void] {
  const { opened } = useThreadParts()
  const [value, setValue] = useState<T>(() =>
    // Each key belongs to one part, which gives one type.
    opened.has(key) ? (opened.get(key) as T) : initial,
  )
  return [
    value,
    (next) => {
      opened.set(key, next)
      setValue(next)
    },
  ]
}
