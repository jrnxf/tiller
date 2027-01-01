// The words that wait in the composer of each thread, on this phone. They stay
// over a restart of the app. A thread id is the id of its machine only, so the
// key holds the machine too.
import { draftStore } from "@jrnxf/tiller/chat/client"
import Storage from "expo-sqlite/kv-store"

export const drafts = draftStore({
  get: (key) => Storage.getItemSync(key),
  set: (key, value) => Storage.setItemSync(key, value),
})

/** Drops the words that wait for the threads of a machine. */
export const forgetDrafts = (machine: string) =>
  drafts.forget(draftKey(machine, ""))

export const draftKey = (machine: string, thread: string) =>
  `${machine}/${thread}`
