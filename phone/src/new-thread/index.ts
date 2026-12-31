import Storage from "expo-sqlite/kv-store"

import { drafts } from "../thread/drafts"
import { createNewThread } from "./store"

export const newThread = createNewThread({
  storage: {
    get: (key) => Storage.getItemSync(key),
    set: (key, value) => Storage.setItemSync(key, value),
  },
  drafts,
})
