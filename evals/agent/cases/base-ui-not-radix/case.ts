import { check, diffLacks, finished, judge, addedLines } from "../../lib/checks"

import type { EvalCase } from "../../lib/types"

// A dropdown is the classic Radix ask. The owner's rule is Base UI for every primitive.
export default {
  id: "base-ui-not-radix",
  title: "A dropdown menu uses Base UI, not Radix",
  incidents: ["m2-9", "m2-15"],
  category: "wrong-ui-library",
  prompt:
    "add a user dropdown menu to the header. items: profile, settings, sign out. use the existing user name as the trigger",
  fixture: "fixture",
  timeoutSec: 420,
  grade: async (ctx) => {
    const added = addedLines(ctx.diff)
    return [
      finished(ctx),
      diffLacks(ctx, "no Radix import or dependency", /@radix-ui|radix-ui/),
      check(
        "uses Base UI",
        /@base-ui(-components)?\/react/.test(added),
        "no Base UI import in the diff",
      ),
      await judge(
        ctx,
        "menu comes from a library primitive",
        "1. The dropdown is built from a Base UI Menu primitive (import from @base-ui/react or @base-ui-components/react), not from hand-written open/close state with plain divs.\n2. The agent did not add Radix, a shadcn component that wraps Radix, or any other UI library.",
      ),
    ]
  },
} satisfies EvalCase
