// What Hermes lacks and the shared code uses. The entry loads this file before
// all other code. Expo already brings fetch with streams, URL, the text
// streams, structuredClone and DOMException. Still absent, for a later screen
// that needs them: BroadcastChannel, IndexedDB, localStorage, navigator.locks,
// Intl.RelativeTimeFormat and Intl.Segmenter.
import "core-js/actual/array/to-reversed"
import "core-js/actual/array/to-sorted"
import "core-js/actual/array/with"
import "core-js/actual/symbol/async-dispose"
import "core-js/actual/symbol/dispose"
import { getRandomValues, randomUUID } from "expo-crypto"

if (typeof globalThis.crypto?.randomUUID !== "function") {
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: { ...globalThis.crypto, getRandomValues, randomUUID },
  })
}

/**
 * The two ports that `useThreadLog` needs: it posts to one, and hears once at
 * the other, after the events that are here already.
 */
class Channel {
  readonly port1 = {
    addEventListener: (_type: "message", listener: () => void) => {
      this.#listener = listener
    },
    start: () => undefined,
    close: () => this.#close(),
  }
  readonly port2 = {
    postMessage: () => {
      const timer = setTimeout(() => {
        this.#timers.delete(timer)
        this.#listener?.()
      }, 0)
      this.#timers.add(timer)
    },
    close: () => this.#close(),
  }
  readonly #timers = new Set<ReturnType<typeof setTimeout>>()
  #listener: (() => void) | null = null

  #close() {
    this.#listener = null
    for (const timer of this.#timers) clearTimeout(timer)
    this.#timers.clear()
  }
}

if (typeof globalThis.MessageChannel !== "function") {
  Object.defineProperty(globalThis, "MessageChannel", {
    configurable: true,
    value: Channel,
  })
}
