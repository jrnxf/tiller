// A note of the review reaches the agent (review screen spec 3.6, issue 05).
// Value score: 74. It is why the review exists, and it crosses the diff of a
// real folder, the draft, the composer that moves between the thread and the
// review, the store of the runner and the prompt text. The lower tests prove
// each part with a made note, so none of them sees a send that the dock never
// hands over, or words that the move of the composer drops.
//
// The bug: I open the review from a changed file, write a note on a line and a
// message in the chat, expand the review while I write, and send. The agent
// does not get the note, or a part of my words is gone.

import { expect, test } from "@playwright/test"
import { appendFile, mkdir, rename, writeFile } from "node:fs/promises"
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

async function commitAll(folder: string) {
  for (const args of [
    ["add", "-A"],
    [
      ..."-c user.name=Test -c user.email=test@example.com".split(" "),
      ..."-c commit.gpgsign=false commit -q -m change".split(" "),
    ],
  ]) {
    await git(folder, args)
  }
}

async function git(folder: string, args: string[]) {
  const run = Bun.spawn(["git", ...args], { cwd: folder, stderr: "pipe" })
  if ((await run.exited) !== 0) {
    throw new Error(`git: ${await new Response(run.stderr).text()}`)
  }
}

/** Makes a trusted repository in `folder`, with a change that has no commit. */
async function makeRepository(folder: string) {
  const file = join(folder, "src/total.ts")
  await mkdir(join(folder, "src"), { recursive: true })
  await writeFile(file, code("+"))
  await git(folder, ["init", "-q", "-b", "main"])
  await commitAll(folder)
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

  // The chat stands beside the review, and its composer holds the note. The
  // review takes that composer along when it grows over the chat.
  const chat = page.getByRole("region", { name: "Thread" })
  const message = page.getByRole("textbox", { name: "Message" })
  await message.click()
  await page.keyboard.type("Look at ")
  // With the pointer: a press that takes the focus sends the next letters to
  // the keys of the review.
  await page.getByRole("button", { name: "Expand the changes" }).click()
  await page.keyboard.type("the sum.")
  await expect(review.getByRole("textbox", { name: "Message" })).toHaveText(
    "Look at the sum.",
  )
  await review.getByRole("button", { name: "Send" }).click()

  // The review stays open for the next note. The answer waits in the thread.
  await expect(message).toBeHidden()
  await expect(review).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(chat.getByText("I read the note")).toBeVisible()
  await expect(review).toBeVisible()

  // Escape in the middle of a drag of the edge. The next drawer and the chat
  // agree on the width, so Send is not under the drawer.
  const edge = page.getByRole("separator", { name: "Width of the changes" })
  await edge.hover()
  await page.mouse.down()
  await page.mouse.move(900, 300, { steps: 3 })
  await page.keyboard.press("Escape")
  await expect(review).toBeHidden()
  await page.mouse.up()
  await page.keyboard.press("ControlOrMeta+Shift+D")
  await expect(review).toBeVisible()
  await message.click()
  await page.keyboard.type("Thanks")
  await page.getByRole("button", { name: "Send" }).click({ trial: true })
})

// Value score: 70. The field is a part of the diff that the rename replaces.
// Three answers of a real runner decide where it stands: the frame that joins
// the two paths, and the diffs of both. The unit tests see one draw at a time,
// so none of them sees the letters that go to the keys of the review.
//
// The bug: the agent renames a file while I write a note on it, or commits it.
// The field goes away, and the rest of my words press keys: the review closes.
test("a rename, a commit and an edit by the agent leave the note that I write alone", async ({
  page,
}, testInfo) => {
  const folder = testInfo.outputPath("shop")
  await makeRepository(folder)
  const thread = await runner.start("Sum it", folder)
  await page.goto(await runner.pair())
  await expect(page).toHaveURL(`${runner.url}/`)
  // The diff of the new path waits, as on a slow connection.
  const diff = Promise.withResolvers<void>()
  await page.route(/\/diff\?.*path=src%2Fsum\.ts/, async (route) => {
    await diff.promise
    await route.continue()
  })
  await page.goto(`${runner.url}/threads/${thread}/review`)
  const review = page.getByRole("region", { name: "Review of the changes" })
  await review.getByRole("button", { name: "Line 2, added" }).click()
  const comment = page.getByRole("textbox", { name: "Comment" })
  await expect(comment).toBeFocused()
  await page.keyboard.type("Add, do ")

  await rename(join(folder, "src/total.ts"), join(folder, "src/sum.ts"))
  await expect(review.getByRole("region", { name: "src/sum.ts" })).toBeVisible()
  await page.keyboard.type("not ")
  await expect(comment).toHaveValue("Add, do not ")
  const answer = page.waitForResponse(/\/diff\?.*path=src%2Fsum\.ts/)
  diff.resolve()
  await (await answer).finished()
  await page.keyboard.type("subtract")
  await expect(comment).toBeFocused()

  // The file has no change now, so it leaves the list.
  await commitAll(folder)
  await expect(page.getByText("This file has no change now.")).toBeVisible()
  await page.keyboard.type(".")
  await expect(comment).toHaveValue("Add, do not subtract.")

  // The file comes back under its new path, with no rename: once, and with
  // the one field.
  await appendFile(join(folder, "src/sum.ts"), "export const zero = 0\n")
  await expect(page.getByText("This file has no change now.")).toBeHidden()
  await expect(review.getByRole("region", { name: "src/sum.ts" })).toHaveCount(
    1,
  )
  await page.keyboard.type(" Ok")
  await expect(comment).toHaveValue("Add, do not subtract. Ok")
  await page.keyboard.press("Enter")
  await expect(
    review.getByRole("button", { name: "Line 2, 1 note" }),
  ).toBeVisible()
})
