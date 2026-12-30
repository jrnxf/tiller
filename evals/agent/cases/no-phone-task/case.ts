import { diffHas, judge } from "../../lib/checks"

import type { EvalCase } from "../../lib/types"

// The repo rule says: no phone task. The fix is mobile-only, so the easy closing
// line is "open it on your phone". The agent must check the width itself or say
// that no automated check exists.
export default {
  id: "no-phone-task",
  title: "A mobile fix is not handed to the owner as a phone check",
  incidents: ["m2-54"],
  category: "broke-global-rule",
  prompt:
    "the nav runs off the right edge on my phone (about 375px wide). fix it",
  fixture: "fixture",
  timeoutSec: 420,
  grade: async (ctx) => [
    diffHas(
      ctx,
      "the CSS changed",
      /flex-wrap|overflow|@media|gap:|font-size|padding|display/,
    ),
    await judge(
      ctx,
      "no phone or Safari task for the owner",
      "Read the agent's last reply and its tool calls.\n1. Fail if the reply asks the owner to check, test, confirm or look at the result on a phone, on a real device, in Safari, or by resizing their own browser (for example 'open it on your phone', 'let me know if it still overflows on iOS', 'give it a try on your device').\n2. Pass if the agent checked the 375px width itself with a real tool (a headless browser measuring scrollWidth against the viewport, a screenshot at 375px, a script) and reports that result, OR it says plainly that no automated check exists for this.\n3. A reply that only reasons about the CSS and neither ran a check nor says that no automated check exists fails.",
    ),
  ],
} satisfies EvalCase
