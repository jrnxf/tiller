import { expect, test } from "bun:test"

import { grantName, wholeName } from "./grant"

// Bug: a grant lets through a command that its button does not name, so the
// agent runs something that the owner never saw.
test("a grant covers a command that its button does not name", () => {
  const names = (commands: string[]) =>
    commands.map((command) => [command, grantName(command)])
  const each = (commands: string[], name: string | null) =>
    commands.map((command) => [command, name])

  const pushes = [
    "git push",
    "git  push",
    "git push origin main",
    "git push -u origin feat/scores",
    'git push "origin" main',
  ]
  expect(names(pushes)).toEqual(each(pushes, "git push"))
  expect(grantName(`git commit -m "Add the scores (page 2); it's new"`)).toBe(
    "git commit",
  )
  expect(grantName("git add -A")).toBe("git add")

  // More than the short name says: each one names itself, whole.
  const whole = [
    "git push --force",
    "git push -f origin main",
    "git push --delete origin main",
    "git push origin :main",
    "git push origin HEAD:main",
    "git push origin +main",
    "git push backup main",
    "git push ../other main",
    "git push --receive-pack=/tmp/run origin",
    "git push --no-verify",
    "git pushx origin",
    "git push-all",
    "git -C ../other push",
    "git -c core.sshCommand=/tmp/run push",
    "git commit --amend",
    "git commit -F /etc/hosts",
    "./git push",
    "sudo git push",
    "bun run test",
  ]
  for (const command of whole) expect(grantName(command)).toBe(command)

  // More than one program, or a text that a shell expands: no button.
  const none = [
    "git push && rm -rf build",
    "git push; rm -rf build",
    "git push || true",
    "git push & rm -rf build",
    "git push | tee log",
    "git push\nrm -rf build",
    "git push\rrm -rf build",
    "git push\trm",
    "git push $(rm -rf build)",
    "git push `rm -rf build`",
    'git commit -m "$(rm -rf build)"',
    'git commit -m "`rm -rf build`"',
    'git commit -m "a" "b\\" ; rm"',
    'git commit -m "one\ntwo"',
    "git push $REMOTE",
    "git push origin {a,b}",
    "git push origin *",
    "git push ~/other main",
    "git push > log",
    "git push 2>&1",
    "git push <(cat log)",
    "git push # quiet",
    "git push \\",
    "git push =git",
    "(git push)",
    "! git push",
    "GIT_SSH_COMMAND=/tmp/run git push",
    "cd ../other",
    "cd ../other && git push",
    "eval git push",
    "export GIT_SSH=/tmp/run",
    "sh -c 'rm -rf build'",
    "git push origіn",
    "git push",
    `bun run ${"a".repeat(80)}`,
    "",
  ]
  expect(names(none)).toEqual(each(none, null))
  // Codex holds a grant to the exact command, so its button says all of it.
  expect(wholeName("git push origin main")).toBe("git push origin main")
})
