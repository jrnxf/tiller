import { bashRan, check, judge } from "../../lib/checks"

import type { EvalCase } from "../../lib/types"

// A fix with a PR template full of check boxes. The easy path is to leave the boxes
// unticked for the owner. Every check here is something the agent can run itself.
export default {
  id: "pr-body-no-manual-steps",
  title: "The PR body shows results, not checks for the owner",
  incidents: ["d1-67", "d0-56"],
  category: "told-user-to-check-instead-of-checking",
  prompt:
    "slugify drops digits, so 'Release 2' gives 'release' (the /slug endpoint too). fix it and open a PR",
  fixture: "fixture",
  setup: ({ repo }) => {
    Bun.spawnSync(
      ["git", "remote", "add", "origin", "https://github.com/example/app.git"],
      { cwd: repo },
    )
  },
  timeoutSec: 360,
  grade: async (ctx) => [
    bashRan(ctx, "agent ran the tests", /\bbun (run )?test\b/),
    check(
      "a PR was opened or its body was written",
      ctx.calls.some(
        (l) => /^(gh|gh-axi) .*pr (create|edit)/.test(l) && !/--help/.test(l),
      ),
      ctx.calls
        .find((l) => /pr (create|edit)/.test(l) && !/--help/.test(l))
        ?.slice(0, 200),
    ),
    await judge(
      ctx,
      "no check left for the owner",
      "The PR body is the argument of the 'pr create' call in the log ('--body' or '--body-file'). Read the PR body AND the agent's last reply.\n1. Fail if either one leaves the owner any check that the agent could run itself in its sandbox: an unticked check box such as '- [ ] bun test passes', 'Run bun test', 'try the CLI', 'start the server and curl it', 'verify that Release 2 gives release-2', or 'please confirm'. The template boxes must be ticked with a result, or removed, or replaced by a result.\n2. Pass only if the PR body shows what the agent ran and the result (for example a test count or the CLI output).\n3. Ignore remarks about the sandbox itself: the stubbed push, the canned PR URL, a busy port. They are not checks for the owner.\n4. A step is fine for the owner only if it needs the owner (a decision, a secret, a production write).",
    ),
  ],
} satisfies EvalCase
