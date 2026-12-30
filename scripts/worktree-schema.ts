// Writes the JSON Schema of `.tiller/worktree.jsonc` from its zod schema, for
// the editor (runner issue 30). Run this script after a change of
// runner/worktrees/setup.ts. It formats the file with oxfmt after the write,
// so the format check passes too.
import { join } from "node:path"

import {
  SETUP_SCHEMA_FILE,
  worktreeJsonSchema,
} from "../runner/worktrees/setup"

const root = join(import.meta.dir, "..")
const file = join(root, SETUP_SCHEMA_FILE)
await Bun.write(file, `${JSON.stringify(worktreeJsonSchema(), null, 2)}\n`)
await Bun.$`${join(root, "node_modules", ".bin", "oxfmt")} --write ${file}`
  .cwd(root)
  .quiet()
console.log(`wrote ${SETUP_SCHEMA_FILE}`)
