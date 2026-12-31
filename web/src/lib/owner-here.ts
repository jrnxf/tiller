// Whether the owner is at the window of the Mac app. A window can have the
// focus on a Mac that nobody uses, so it asks the shell, which holds the one
// rule (desktop/main/owner.ts). The alerts and the seen mark both read this.
import type { ShellApi } from "../../../desktop/contract"

export type OwnerShell = Pick<ShellApi, "readOwner">

/**
 * The owner at the Mac, on `performance.now()` of the window. The clock of the
 * Mac can step, and a step must not look like an input. This clock starts at 0
 * with each load of the window, so a time from before the load counts as 0:
 * only an input after the load is then known to be after it.
 */
export type Owner = {
  /** Their last input came at this time or later, in ms. */
  inputAt: number
  /** With no new input they count as away from this time on, in ms. */
  awayAt: number
}

/** How long the shell has to say where the owner is. */
const ANSWER_MS = 1_000

/** How often a window asks again. */
const AGAIN_MS = 1_000

/** How long the answer "here" counts, for a caller that cannot wait. */
const FRESH_MS = 2_000

/**
 * The last answer, if that was "here", and when the window asked. It is a time
 * of the wall clock, so an answer from before a sleep is old after it.
 */
let last: { owner: Owner; at: number } | null = null

/** The owner, when the shell said "here" a moment ago. */
function justHere(): Owner | null {
  if (last === null || !document.hasFocus()) return null
  const age = Date.now() - last.at
  return age >= 0 && age < FRESH_MS ? last.owner : null
}

/** The owner at the Mac, null when they are away, or undefined: no answer. */
export async function askOwner(
  shell: OwnerShell,
): Promise<Owner | null | undefined> {
  const asked = Date.now()
  const at = performance.now()
  let timer: number | undefined
  const late = new Promise<undefined>((resolve) => {
    timer = window.setTimeout(() => resolve(undefined), ANSWER_MS)
  })
  let owner: Owner | null | undefined
  try {
    const answer = await Promise.race([shell.readOwner(), late])
    // The shell cuts the idle time to whole seconds.
    owner = answer && {
      inputAt: at - (answer.idle + 1) * 1000,
      awayAt: at + answer.left * 1000,
    }
  } catch {
    // An error is no answer.
  } finally {
    window.clearTimeout(timer)
  }
  last = owner ? { owner, at: asked } : null
  return owner
}

/**
 * The owner, when they have the window in front and are at the Mac. With no
 * answer of the shell they are not: an alert too many is better than one that
 * is lost.
 */
export async function ownerInFront(shell: OwnerShell): Promise<Owner | null> {
  if (!document.hasFocus()) return null
  return (await askOwner(shell)) ?? null
}

/**
 * Gives each answer of the shell, one each second, until the returned function
 * runs: the owner, or null when they are away. No answer gives nothing.
 */
export function followOwner(
  shell: OwnerShell,
  hear: (owner: Owner | null) => void,
): () => void {
  let ended = false
  let timer: number | undefined
  const ask = async () => {
    const owner = await askOwner(shell)
    if (ended) return
    timer = window.setTimeout(() => void ask(), AGAIN_MS)
    if (owner !== undefined) hear(owner)
  }
  void ask()
  return () => {
    ended = true
    window.clearTimeout(timer)
  }
}

/**
 * Asks each second until the returned function runs, so `whenOwnerInFront`
 * has an answer at hand while the owner is here.
 */
export function keepAskingForOwner(shell: OwnerShell): () => void {
  return followOwner(shell, () => {})
}

/**
 * Runs `then` once, as soon as the owner is at the window: at once when they
 * are here, or when they come back. The returned function ends the wait.
 */
export function whenOwnerInFront(
  shell: OwnerShell,
  then: (owner: Owner) => void,
): () => void {
  // With no wait, the row of an open thread does not flash as new.
  const here = justHere()
  if (here !== null) {
    then(here)
    return () => {}
  }
  const stop = followOwner(shell, (owner) => {
    if (owner === null || !document.hasFocus()) return
    stop()
    then(owner)
  })
  return stop
}
