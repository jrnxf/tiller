// What this phone keeps of each machine beside its pairing: the saved copy of
// its threads, the outbox with the messages that wait for it, and what it said
// of its projects and agents, so that a new thread can wait too.
//
// All go when the machine does not know this phone any more, and when the
// owner removes the machine. Another machine keeps its own.
import {
  openOutbox,
  openSavedThreads,
  type Fetch,
  type Outbox,
  type SavedDevice,
  type SavedThreads,
} from "@jrnxf/tiller/chat/client"

export type MachineCopies = {
  outbox: Outbox
  saved: SavedThreads
  /** The last answer about a new thread (`../new-thread/facts.ts`). */
  facts: {
    read(): string | null
    keep(text: string): void
    /** Drops it, and keeps nothing more. False: it is still there. */
    clear(): boolean
  }
}

export type Copies = {
  open(machine: {
    url: string
    fetch: Fetch
    onSignedOut: () => void
  }): MachineCopies
  /** Drops all of it, and ends them. False: this phone may still have a part. */
  forget(copies: MachineCopies): Promise<boolean>
  /** Drops what an older pairing left for an address. False: as `forget`. */
  wipe(url: string): Promise<boolean>
}

/** A disk that does not take the delete must not hold the screen. */
const FORGET_MS = 5000

const noFetch: Fetch = () => Promise.reject(new TypeError("No machine."))

async function forget({
  outbox,
  saved,
  facts,
}: MachineCopies): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), FORGET_MS)
  })
  // First, because the clear of the outbox empties the log of their file.
  const noFacts = facts.clear()
  const gone = Promise.all([
    // It tries until the delete works, and only then it closes.
    outbox.clear().then(outbox.close),
    saved.clear(),
  ]).then(([, isGone]) => isGone && noFacts)
  try {
    return await Promise.race([gone, late])
  } finally {
    clearTimeout(timer)
  }
}

function factsOf({ beside }: SavedDevice, url: string): MachineCopies["facts"] {
  const key = `new-thread-facts ${url}`
  let closed = false
  const read = () => {
    try {
      return beside?.get(key) || null
    } catch {
      return null
    }
  }
  const put = (text: string) => {
    if ((read() ?? "") === text) return
    try {
      beside?.set(key, text)
    } catch {
      // The machine says it again.
    }
  }
  return {
    read,
    keep(text) {
      if (!closed) put(text)
    },
    clear() {
      closed = true
      put("")
      try {
        return !beside?.get(key)
      } catch {
        return false
      }
    },
  }
}

export function createCopies(device: SavedDevice): Copies {
  const open: Copies["open"] = ({ url, fetch, onSignedOut }) => ({
    outbox: openOutbox({ device, base: url, fetch, onSignedOut }),
    saved: openSavedThreads({ device, base: url }),
    facts: factsOf(device, url),
  })

  return {
    open,
    forget,
    wipe: (url) =>
      forget(open({ url, fetch: noFetch, onSignedOut: () => undefined })),
  }
}
