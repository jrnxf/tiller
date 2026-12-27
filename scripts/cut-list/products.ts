// The two products of the repository, for the cut list (scripts/cut-list.ts).
// What stays: threads, automations, the runner, the hub and the desktop app.
// What goes: the agents in code (docs/specs/remove-agents-in-code/spec.md).
//
// An import graph cannot know which product owns a file. This list says it
// for the files that the agents in code own, by reading them, and the walk
// finds the rest. When a task of the removal moves a file or splits it,
// change this list in the same pull request.

/** Where the product that stays starts. */
export const STAY_ROOTS: readonly string[] = [
  "desktop/main/index.ts",
  "desktop/preload/index.ts",
  "platform/cli.ts",
  // The parked receive path (spec section 4, item 5): nothing starts it, and
  // it stays.
  "platform/triggers/relay.ts",
  "platform/triggers/webhook.ts",
  "registry.json",
  "relay/src/index.ts",
  "runner/main.ts",
  "web/index.html",
  "web/public/sw.js",
]

/**
 * The files that the agents in code own. A name with a "/" at its end is a
 * folder. The walk of what stays stops at each one, and the walk of what goes
 * starts at each one.
 */
export const GOES: readonly string[] = [
  // The folders outside the service.
  "examples/",
  "sandbox/",
  "schemas/run-profile.v1.schema.json",
  "skills/",
]
