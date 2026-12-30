import { expect, test } from "bun:test"

import { codexUpdate } from "./codex"

// The bug: Settings gives the npm command to an owner who installed Codex with
// Homebrew, so the owner gets a second Codex and the old one still runs.
test.each([
  [
    "/opt/homebrew/Caskroom/codex/0.120.0/codex",
    true,
    "brew upgrade --cask codex",
  ],
  [
    "/opt/homebrew/lib/node_modules/@openai/codex/bin/codex.js",
    true,
    "npm install -g --prefix /opt/homebrew @openai/codex@latest",
  ],
  // The command would fail, or the runner does not know how it got there.
  ["/usr/lib/node_modules/@openai/codex/bin/codex.js", false, null],
  ["/home/user/bin/codex", true, null],
])(
  "a Codex at %s has the update command of its installer",
  (file, can, line) => {
    expect(codexUpdate(file, () => can)).toBe(line)
  },
)
