// The key of New thread, as the parts of the page show it. In the browser it
// is the letter N, and in the chat of a thread a letter goes to the field, so
// no part shows N there. The shell has ⌘N, which works on each page.
import * as React from "react"

import { newThreadKey, type KeyId } from "@/lib/keys"
import { shell } from "@/lib/shell"

/** True while the chat of the open thread takes the letters. */
export const ChatTakesLetters = React.createContext(false)

/** The key that opens a new thread from here, or null when none does. */
export function useNewThreadKey(): KeyId | null {
  const chat = React.useContext(ChatTakesLetters)
  return chat && !shell ? null : newThreadKey
}
