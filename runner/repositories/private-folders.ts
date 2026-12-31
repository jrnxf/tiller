// The folders that a paired device cannot add (runner spec 5.11): the data of
// the runner, and the folders where the usual tools keep keys and sign-ins. A
// thread in one of them could read them with no question. The owner can still
// trust such a folder on the socket.
import { join } from "node:path"

import { covers } from "./path"

/** Below the home folder. */
const PRIVATE = [
  ".ssh",
  ".gnupg",
  ".aws",
  ".azure",
  ".kube",
  ".docker",
  ".password-store",
  ".claude",
  ".codex",
  ".mozilla",
  ".config/gh",
  ".config/gcloud",
  ".config/op",
  ".config/sops",
  ".config/google-chrome",
  ".config/chromium",
  ".local/share/keyrings",
  "Library",
]

/**
 * True when the real folder `real` is a private folder, is in one or holds
 * one. `home` and `data`, the data folder of the runner, are real paths too.
 */
export function isPrivate(real: string, home: string, data: string): boolean {
  return [data, ...PRIVATE.map((name) => join(home, name))].some(
    (one) => covers(one, real) || covers(real, one),
  )
}
