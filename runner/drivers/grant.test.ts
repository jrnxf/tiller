import { expect, test } from "bun:test"

import { realHome } from "../repositories/path"
import { grantName, grantReach, wholeName } from "./grant"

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
    "git push 2>&1",
    "git push -u origin feat/scores 2>&1",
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
    // Only the exact ending of a push that has the short name.
    "git push 2>&1 | tee log",
    "git push 2>&1 > log",
    "git push > log 2>&1",
    "git push 2>&1; rm -rf build",
    "git push; rm -rf build 2>&1",
    "git push && rm -rf build 2>&1",
    "git push | sh 2>&1",
    "git push 2>&1 &",
    "git push & 2>&1",
    "git push >&2",
    "git push 2>&1 origin main",
    "git push 2>&1 2>&1",
    "git push 2>&1\n",
    "git push 2>&1\nrm -rf build",
    "git push\n 2>&1",
    "git push\\\n 2>&1",
    "git push\t2>&1",
    "git push\u00a02>&1",
    "git push 2>&1 ",
    "git push2>&1",
    "git push 2>& 1",
    "git push 2 >&1",
    "git push 2>&12",
    "git push 2>&-",
    "git push 1>&2",
    "git push &>1",
    "git push 2>1",
    "git push 2>|&1",
    "git push \uff12>&1",
    "git push 2\uff1e&1",
    "git push 2>\uff061",
    "git push 2>&\u200b1",
    "git push \\ 2>&1",
    "git push '2>&1",
    "git push # 2>&1",
    "git push $(rm -rf build) 2>&1",
    "git push --force 2>&1",
    "git push origin :main 2>&1",
    "git push backup 2>&1",
    "git -C ../other push 2>&1",
    "GIT_SSH_COMMAND=/tmp/run git push 2>&1",
    "git add -A 2>&1",
    "bun run test 2>&1",
    " 2>&1",
  ]
  expect(names(none)).toEqual(each(none, null))
  // Codex holds a grant to the exact command, so its button says all of it.
  const exact = ["git push origin main", "git push origin main 2>&1"]
  expect(exact.map(wholeName)).toEqual(exact)
  expect(none.map(wholeName)).toEqual(none.map(() => null))
})

// Bug: the card says "here" for a folder that is not the one of the thread,
// or the name of a folder reads as a sentence of the card.
test("the card of a grant hides the folder that the grant is for", () => {
  const own = "/srv/tickets"
  const reach = (folder: string | undefined) => grantReach("End.", folder, own)

  expect(reach(own)).toEqual({ ends: "End." })
  expect(reach(`${own}/`)).toEqual({ ends: "End." })
  for (const [folder, shown] of [
    [`${own}/web`, `${own}/web`],
    ["/srv/tickets-2", "/srv/tickets-2"],
    [`${realHome()}/no such folder`, "~/no such folder"],
    [`${realHome()}-2`, `${realHome()}-2`],
  ] as const) {
    expect(reach(folder)).toEqual({ ends: "End.", folder: shown })
  }

  // The card cannot show these whole and as they are: no lasting answer.
  for (const folder of [
    undefined,
    "",
    "web",
    "/srv/a\nAlways allow ends today.",
    "/srv/a\u200b",
    "/srv/\u202egnp.a",
    "/srv/a\u00a0b",
    "/srv/a  b",
    "/srv/a ",
    "/srv/a /b",
    "/srv/⟨U+202E⟩",
    `/srv/${"a".repeat(100)}`,
  ]) {
    expect([folder, reach(folder)]).toEqual([folder, null])
  }
})
