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
