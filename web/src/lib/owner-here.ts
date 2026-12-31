// Whether the owner is at the window of the Mac app. A window can have the
// focus on a Mac that nobody uses, so it asks the shell, which holds the one
// rule (desktop/main/owner.ts). The alerts and the seen mark both read this.
import type { ShellApi } from "../../../desktop/contract"

type OwnerShell = Pick<ShellApi, "isOwnerHere">

/** How long the shell has to say that the owner is here. */
const HERE_MS = 1_000

/** How often a window asks again. */
const AGAIN_MS = 1_000

/** How long the answer "here" counts, for a caller that cannot wait. */
const FRESH_MS = 2_000

/**
 * When the window asked for the last answer, if that was "here". It is a time
 * of the wall clock, so an answer from before a sleep is old after it.
 */
let hereAt: number | null = null

/** The shell said "here" a moment ago. */
function wasJustHere(): boolean {
  if (hereAt === null || !document.hasFocus()) return false
  const age = Date.now() - hereAt
  return age >= 0 && age < FRESH_MS
}

/**
 * The owner has the window in front and is at the Mac. With no answer of the
 * shell they are not: an alert too many is better than one that is lost.
 */
export async function ownerInFront(shell: OwnerShell): Promise<boolean> {
  if (!document.hasFocus()) return false
  const asked = Date.now()
  let timer: number | undefined
  const late = new Promise<boolean>((resolve) => {
    timer = window.setTimeout(() => resolve(false), HERE_MS)
  })
  let here = false
  try {
    here = await Promise.race([shell.isOwnerHere(), late])
  } catch {
    // An error is no answer.
  } finally {
    window.clearTimeout(timer)
  }
  hereAt = here ? asked : null
  return here
}

/**
 * Asks each second until the returned function runs, so `whenOwnerInFront`
 * has an answer at hand while the owner is here.
 */
export function keepAskingForOwner(shell: OwnerShell): () => void {
  const ask = () => void ownerInFront(shell)
  ask()
  const timer = window.setInterval(ask, AGAIN_MS)
  return () => window.clearInterval(timer)
}

/**
 * Runs `then` once, as soon as the owner is at the window: at once when they
 * are here, or when they come back. The returned function ends the wait.
 */
export function whenOwnerInFront(
  shell: OwnerShell,
  then: () => void,
): () => void {
  let ended = false
  let timer: number | undefined
  const ask = async () => {
    const here = await ownerInFront(shell)
    if (ended) return
    if (here) then()
    else timer = window.setTimeout(() => void ask(), AGAIN_MS)
  }
  // With no wait, the row of an open thread does not flash as new.
  if (wasJustHere()) then()
  else void ask()
  return () => {
    ended = true
    window.clearTimeout(timer)
  }
}
