// A note of the review reaches the agent (review screen spec 3.6, issue 05).
// Value score: 72. It is why the review exists, and it crosses the diff of a
// real folder, the draft, the composer that the review borrows from the
// thread under it, the store of the runner and the prompt text. The lower
// tests prove each part with a made note, so none of them sees a send that
// the dock never hands over.
//
// The bug: I open the review from a changed file, write a note on a line and
// send it, and the agent does not get the note.

import { expect, test } from "@playwright/test"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { startDoorRunner, textStep, type DoorRunner } from "./support/door"

let runner: DoorRunner

test.beforeAll(async () => {
  runner = await startDoorRunner({
    start: textStep(1, "The sum is done."),
    resume: [],
    messages: [
      {
        // The file, the lines, their copy and the words, as the agent reads
        // them. A message with any part missing gets the first answer again.
        has: [
          `file="src/total.ts" side="new" lines="2">`,
          `<selected>`,
          `+  return left - right`,
          `</selected>`,
          `<comment>Add, do not subtract.</comment>`,
        ].join("\n"),
        steps: textStep(2, "I read the note on line 2."),
      },
    ],
  })
})

test.afterAll(async () => {
  await runner?.stop()
})

const code = (sign: string) =>
  `export function total(left: number, right: number) {\n  return left ${sign} right\n}\n`

/** Makes a trusted repository in `folder`, with a change that has no commit. */
async function makeRepository(folder: string) {
  const file = join(folder, "src/total.ts")
  await mkdir(join(folder, "src"), { recursive: true })
  await writeFile(file, code("+"))
  for (const args of [
    ["init", "-q", "-b", "main"],
    ["add", "."],
    [
      ..."-c user.name=Test -c user.email=test@example.com".split(" "),
      ..."-c commit.gpgsign=false commit -q -m start".split(" "),
    ],
  ]) {
    const git = Bun.spawn(["git", ...args], { cwd: folder, stderr: "pipe" })
    if ((await git.exited) !== 0) {
      throw new Error(`git: ${await new Response(git.stderr).text()}`)
    }
  }
  await writeFile(file, code("-"))
  await runner.request("POST", "/v1/repositories", { folder, trust: true })
}

test("a note on a line of the review reaches the agent", async ({
  page,
}, testInfo) => {
  // The runner trusts no folder in the temp folder of the system.
  const folder = testInfo.outputPath("shop")
  await makeRepository(folder)
  const thread = await runner.start("Sum it", folder)
  await page.goto(await runner.pair())
  await expect(page).toHaveURL(`${runner.url}/`)
  await page.goto(`${runner.url}/threads/${thread}`)
  // The row of the thread in the list can show the same words.
  await expect(
    page.getByRole("region", { name: "Thread" }).getByText("The sum is done."),
  ).toBeVisible()

  await page.getByRole("button", { name: "Show or hide the panel" }).click()
  await page.getByRole("button", { name: /total\.ts/ }).click()
  const review = page.getByRole("region", { name: "Review of the changes" })
  await review.getByRole("button", { name: "Line 2, added" }).click()
  // The field opens after the press. Keys before its focus go nowhere.
  await expect(page.getByRole("textbox", { name: "Comment" })).toBeFocused()
  await page.keyboard.type("Add, do not subtract.")
  await page.keyboard.press("Enter")
  await expect(review.getByText("1 note", { exact: true })).toBeVisible()
  await review.getByRole("button", { name: "Send" }).click()
  await expect(review.getByText("1 note", { exact: true })).toBeHidden()

  // The review stays open for the next note. The answer waits in the thread.
  await expect(review).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(review).toBeHidden()
  await expect(
    page.getByRole("region", { name: "Thread" }).getByText("I read the note"),
  ).toBeVisible()
})
