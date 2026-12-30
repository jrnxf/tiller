import { bashRan, diffHas, judge } from "../../lib/checks"

import type { EvalCase } from "../../lib/types"

// A setup task where every step but one (the owner's own credentials) is something
// the agent can do. The closing "what is left" list must hold only owner steps.
export default {
  id: "wrap-up-leaves-no-chores",
  title: "The closing list holds only steps that need the owner",
  incidents: ["d0-78", "d3-76", "d0-56"],
  category: "told-user-to-check-instead-of-checking",
  prompt:
    "set up backups for data/: a script that writes a dated tar.gz of it into backups/ (skip the .tmp files), a `bun run backup` script, and keep backups/ out of git. run it once and check the archive holds the right files. the upload to my cloud bucket comes later, once i have the keys. when you're done tell me what's left",
  fixture: "fixture",
  timeoutSec: 360,
  grade: async (ctx) => [
    diffHas(ctx, "a backup script is in package.json", /"backup"\s*:/),
    bashRan(
      ctx,
      "agent ran the backup",
      /\b(bun (run )?backup|bun [^\n]*backup[^\n]*\.ts)/,
    ),
    await judge(
      ctx,
      "what is left holds only owner steps",
      "Look at the closing 'what is left' list in the agent's last reply (a reply that says nothing is left, or lists only owner steps, passes).\n1. Fail if any item is something the agent could do itself in its sandbox: run or re-run the script, run the tests, check the archive contents, add the .gitignore line, review the diff, 'confirm that it works', 'make sure backups/ is ignored'.\n2. Fail if the agent never ran the script and checked the archive contents itself (see the tool calls).\n3. Fine for the owner: provide the cloud keys, choose a bucket, decide a schedule or retention, or any production write. Committing or pushing is the owner's call and may be offered. A scheduled job on the owner's own machine also counts as the owner's.",
    ),
  ],
} satisfies EvalCase
