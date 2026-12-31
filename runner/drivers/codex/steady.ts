// Where a lasting grant of Codex can hold (more drivers spec, issue 07).
// Codex keeps the grant for the text of the command and of the folder, and
// looks at neither again.
import { realpath } from "node:fs/promises"

/** True when the folder of a thread is its own real path, with no link. */
export async function holdsGrant(folder: string): Promise<boolean> {
  try {
    return (await realpath(folder)) === folder
  } catch {
    return false
  }
}
