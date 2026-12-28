// "A new device paired: <name>" in the Mac app (no server spec 5.2), so the
// owner sees a pairing that they did not start. The runner says when a device
// paired. The ids that this window has seen stay in the browser, so a device
// that paired while the app was closed shows its notice at the next start.
import { followPhones } from "@/api/phone"
import { recall, remember } from "@/lib/remember"

import type { ShellApi } from "../../../desktop/contract"

const SEEN = "phone-notice-seen"

/** Follows the new devices until the returned function runs. */
export function startPhoneNotice(shell: Pick<ShellApi, "notify">): () => void {
  let seen = recall<string[]>(SEEN)
  return followPhones((rows) => {
    const known = new Set(seen)
    // With no memory, each device of the list is an old one.
    const fresh = seen === null ? [] : rows.filter(({ id }) => !known.has(id))
    seen = [...new Set([...known, ...rows.map(({ id }) => id)])]
    remember(SEEN, seen)
    for (const { name } of fresh) {
      shell
        .notify({
          settings: "phone",
          title: `A new device paired: ${name}`,
          line: "Not you? Remove it in Settings → Phone.",
        })
        .catch((error: unknown) => {
          console.warn(`[phone] no notice: ${String(error)}`)
        })
    }
  })
}
