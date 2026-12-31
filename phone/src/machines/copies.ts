// What this phone keeps of each machine beside its pairing: the saved copy of
// its threads, and the outbox with the messages that wait for it.
//
// Both go when the machine does not know this phone any more, and when the
// owner removes the machine. Another machine keeps its own.
import {
  openOutbox,
  openSavedThreads,
  type Fetch,
  type Outbox,
  type SavedDevice,
  type SavedThreads,
} from "@jrnxf/tiller/chat/client"

export type MachineCopies = { outbox: Outbox; saved: SavedThreads }

export type Copies = {
  open(machine: {
    url: string
    fetch: Fetch
    onSignedOut: () => void
  }): MachineCopies
  /** Drops both, and ends them. False: this phone may still have a part. */
  forget(copies: MachineCopies): Promise<boolean>
  /** Drops what an older pairing left for an address. False: as `forget`. */
  wipe(url: string): Promise<boolean>
}

/** A disk that does not take the delete must not hold the screen. */
const FORGET_MS = 5000

const noFetch: Fetch = () => Promise.reject(new TypeError("No machine."))

async function forget({ outbox, saved }: MachineCopies): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), FORGET_MS)
  })
  const gone = Promise.all([
    // It tries until the delete works, and only then it closes.
    outbox.clear().then(outbox.close),
    saved.clear(),
  ]).then(([, isGone]) => isGone)
  try {
    return await Promise.race([gone, late])
  } finally {
    clearTimeout(timer)
  }
}

export function createCopies(device: SavedDevice): Copies {
  const open: Copies["open"] = ({ url, fetch, onSignedOut }) => ({
    outbox: openOutbox({ device, base: url, fetch, onSignedOut }),
    saved: openSavedThreads({ device, base: url }),
  })

  return {
    open,
    forget,
    wipe: (url) =>
      forget(open({ url, fetch: noFetch, onSignedOut: () => undefined })),
  }
}
