// The live values of the secret cards (secret prompt spec 5.7). While a
// secret file exists, the runner holds its value in memory, for its thread,
// so the redact sink of that thread can mark an agent that prints the file.
// No file and no row holds them.

const mark = "[redacted]"

/**
 * The shortest value that the redact marks. A shorter one, such as a
 * 6-digit code, would mark each equal number in the text. Such a code stops
 * working after its use. No data gives the number.
 */
export const MIN_REDACT_LENGTH = 8

export type SecretValues = {
  /** Holds the values of one card of a thread until `forget`. */
  add(thread: string, request: string, values: readonly string[]): void
  /** Forgets the values of one card. */
  forget(thread: string, request: string): void
  /** Forgets each value of a thread. */
  forgetThread(thread: string): void
  /** True while the thread holds a live value. */
  live(thread: string): boolean
  /**
   * The text with each whole live value of the thread marked, as it is and
   * in its JSON-escaped form: JSON escapes a `"`, a `\\` or a tab, so a log
   * line of JSON or a value that the agent printed as JSON holds that form.
   */
  redact(thread: string, text: string): string
  /**
   * The length of the longest end of the text that is the start of a live
   * value of the thread, and not the whole value: a live stream holds it
   * back, so a value that comes in two parts is still marked.
   */
  hold(thread: string, text: string): number
}

export function makeSecretValues(): SecretValues {
  /** The values of each card of each thread. */
  const threads = new Map<string, Map<string, readonly string[]>>()

  /** The live values of a thread that the redact marks, longest first. */
  function liveOf(thread: string): string[] {
    const cards = threads.get(thread)
    if (cards === undefined) return []
    const all = new Set<string>()
    for (const values of cards.values()) {
      for (const value of values) {
        if (value.length >= MIN_REDACT_LENGTH) all.add(value)
      }
    }
    return [...all].toSorted((a, b) => b.length - a.length)
  }

  return {
    add(thread, request, values) {
      let cards = threads.get(thread)
      if (cards === undefined) {
        cards = new Map()
        threads.set(thread, cards)
      }
      cards.set(request, [...values])
    },
    forget(thread, request) {
      const cards = threads.get(thread)
      if (cards === undefined) return
      cards.delete(request)
      if (cards.size === 0) threads.delete(thread)
    },
    forgetThread(thread) {
      threads.delete(thread)
    },
    live(thread) {
      return liveOf(thread).length > 0
    },
    redact(thread, text) {
      let clean = text
      for (const value of liveOf(thread)) {
        for (const form of new Set([
          value,
          JSON.stringify(value).slice(1, -1),
        ])) {
          if (clean.includes(form)) clean = clean.replaceAll(form, mark)
        }
      }
      return clean
    },
    hold(thread, text) {
      let longest = 0
      for (const value of liveOf(thread)) {
        const most = Math.min(value.length - 1, text.length)
        for (let length = most; length > longest; length--) {
          if (text.endsWith(value.slice(0, length))) {
            longest = length
            break
          }
        }
      }
      return longest
    },
  }
}
