import { expect, test, type Page } from "@playwright/test"
import { join } from "node:path"

import { startFakeService, type FakeService } from "../scripts/fake-service"
import {
  textStep,
  type Mac,
  type MacOptions,
} from "../tests/support/mac-script"
import { signedInState } from "./support/session"

import type { FakeStep } from "../runner/drivers/fake"

// A thread on a Mac of the hub, from the browser. The file has a service of
// its own: one test restarts it, and the new thread page picks the Mac of the
// newest thread, which another file could start.
test.describe.configure({ mode: "default" })

let service: FakeService
let mac: Mac

const half = "The login form drops the last"
const whole = `${half} character of the password.`

/**
 * A reply that waits for the test in the middle of its text. Its first words
 * come right after the start of the step, as those of a real agent.
 */
const reply = (step: number): FakeStep[] => [
  { kind: "event", event: { type: "step.start", step, kind: "text" } },
  {
    kind: "live",
    delta: { type: "text.delta", step, text: half, stored: false },
  },
  { kind: "hold" },
  ...textStep(step, whole).slice(1),
]

const approval: FakeStep[] = [
  {
    kind: "approval",
    request: {
      step: null,
      toolUseId: "tool-1",
      toolName: "Bash",
      input: { command: "bun run deploy" },
      reason: null,
      question: "Run the deploy?",
      effect: "It deploys the site.",
      fields: [],
      body: null,
      calls: 1,
    },
  },
  ...textStep(1, "The deploy is done."),
]

/** A reply that fills more than a short window. */
const plan = Array.from(
  { length: 20 },
  (_, index) => `${index + 1}. Move the notes of day ${index + 1}.`,
).join("\n")

test.beforeAll(async () => {
  service = await startFakeService({
    staticDir: join(import.meta.dirname, "../web/dist"),
  })
  // By name, so its Bun types stay out of the DOM types of this folder.
  const path = "../tests/support/mac"
  const { startMac } = (await import(path)) as {
    startMac: (options: MacOptions) => Promise<Mac>
  }
  mac = await startMac({
    hub: service,
    name: "Studio Mac",
    script: (text) =>
      text.includes("deploy")
        ? approval
        : text.includes("plan")
          ? textStep(1, plan)
          : // The steps of a thread never repeat a number.
            reply(text.includes("signup") ? 2 : 1),
  })
})

test.afterAll(async () => {
  await mac?.stop()
  await service?.stop()
})

/** Signs the page in, and gives the errors of its console. */
async function signIn(page: Page): Promise<string[]> {
  await page.context().addCookies(signedInState(service.session).cookies)
  const problems: string[] = []
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text())
  })
  page.on("pageerror", (error) => problems.push(error.message))
  return problems
}

/** The kinds of the requests that the driver of the thread got. */
const asked = () => mac.driver().requests.map((request) => request.kind)

// Value 95: the core promise of the app, on a thread. The page, the mailbox
// and the copy of the hub, the line and the runner core are all real, and
// each control crosses them all. No lower test shows a live reply on a page.
//
// The bugs: a thread that starts in the browser shows no text while the agent
// writes it, or loses its first words until the step ends. A reload in the
// middle of a turn loses the text. A message that waits behind a turn is gone
// after Stop, or Stop loses the text of the turn. The production build prints
// an error in the console.
test("a new thread streams, survives a reload, and goes on with the queued message after Stop", async ({
  page,
}) => {
  test.setTimeout(60_000)
  const problems = await signIn(page)
  // An old link names an agent in code. It opens the same page.
  await page.goto(`${service.url}/?agent=echo`)
  await page.getByText("Pick a folder").click()
  await page.locator('[data-slot="new-thread-no-folder"]').click()
  await page.getByRole("textbox").fill("Fix the login form")
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(/\/threads\/[0-9a-f-]{36}$/)
  const view = page.locator('[data-slot="thread-view"]')
  const messages = view.locator('[data-slot="thread-message"]')
  await expect(view).toContainText(half)

  await page.reload()
  await expect(view).toContainText(half)
  await expect(messages).toHaveText(["Fix the login form"])

  // A message in a turn waits for the next one.
  await page.getByRole("textbox").fill("Check the signup form too")
  await page.keyboard.press("Enter")
  await expect(view.getByText("1 queued for the next turn")).toBeVisible()
  await page.getByRole("button", { name: "Stop the turn" }).click()
  await expect.poll(asked).toEqual(["start", "stop", "start"])
  await expect(messages).toHaveText([
    "Fix the login form",
    "Check the signup form too",
  ])

  // The text of the stopped turn stays, and the new turn writes its own.
  await expect(view.getByText(half)).toHaveCount(2)
  await mac.driver().held()
  mac.driver().release()
  await expect(view).toContainText(whole)
  await expect(page.locator('[data-slot="thread-state"]')).toHaveText("Done")
  expect(problems).toEqual([])
})

// Value 62: only a browser lays out a page with scroll anchoring (PR 828).
// While the thread follows the end, the scroller turns scroll anchoring off on
// its viewport. A key that stops the follow must turn it on again.
//
// The bug: a scroll away from the end stopped the follow and left anchoring
// off, so the text moved 120px down when a block above the view grew by
// 120px.
test.describe("in a short window", () => {
  test.use({ viewport: { width: 800, height: 420 } })

  test("a scroll away from the end keeps the text in place when a block above grows", async ({
    page,
  }) => {
    await signIn(page)
    const thread = await mac.start("Write the plan")
    await expect
      .poll(() => mac.log(thread).some(({ event }) => event.type === "result"))
      .toBe(true)
    await page.goto(service.url)
    await page
      .locator(`[data-slot="thin-row"][data-thread="${thread}"]`)
      .click()
    const view = page.locator(
      '[data-slot="thread-view"] [data-slot="message-scroller-viewport"]',
    )
    await expect(view).toContainText("Move the notes of day 20.")
    const place = () =>
      view.evaluate((node) => {
        const ask = node.querySelector("[data-slot=thread-message]")
        return {
          // The message of the owner is wholly above the view.
          above:
            ask !== null &&
            ask.getBoundingClientRect().bottom <
              node.getBoundingClientRect().top,
          end: node.scrollHeight - node.clientHeight - node.scrollTop < 2,
        }
      })
    // The thread opens at its end.
    await expect.poll(place).toEqual({ above: true, end: true })

    await view.focus()
    await page.keyboard.press("ArrowUp")
    await expect.poll(place).toEqual({ above: true, end: false })

    // The message above the view grows by 120px, as a late image does. The
    // reply in the view must stay where it is.
    const moved = await view.evaluate(async (node) => {
      // The scroll of the key ends.
      for (let at = -1; at !== node.scrollTop;) {
        at = node.scrollTop
        await new Promise((done) => setTimeout(done, 100))
      }
      const ask = node.querySelector<HTMLElement>("[data-slot=thread-message]")
      const last = [...node.querySelectorAll("li")].at(-1)
      if (ask === null || last === undefined) throw new Error("No text shows.")
      const before = last.getBoundingClientRect().top
      ask.style.paddingBottom = "120px"
      for (let index = 0; index < 6; index++) {
        await new Promise((done) => requestAnimationFrame(done))
      }
      return Math.round(last.getBoundingClientRect().top - before)
    })
    expect(moved).toBe(0)
  })
})

// Value 85: the phone answers for the Mac, and the copy of the hub is the only
// history that a browser has. The approval must reach the agent, and a
// restart of the service must not lose the thread. It is the last test of the
// file: the Mac takes a moment to come back to the hub that restarted.
//
// The bugs: Approve on the phone never reaches the agent, so the turn waits
// for good. After an update of the service, the thread is empty.
test.describe("on the phone", () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test("Approve lets the turn go on, and a restart of the hub keeps the thread", async ({
    page,
  }) => {
    test.setTimeout(60_000)
    await signIn(page)
    const thread = await mac.start("Run the deploy")
    await page.goto(service.url)
    // The home list of the phone. A tap on its row opens the thread.
    await page
      .locator(`[data-slot="phone-card"][data-thread="${thread}"]`)
      .locator('[data-slot="phone-card-title"]')
      .click()
    const view = page.locator('[data-slot="thread-view"]')
    const card = view.locator('[data-slot="approval-card"]')
    await expect(card).toContainText("Run the deploy?")
    await card.getByRole("button", { name: "Approve" }).click()
    await expect(view).toContainText("The deploy is done.")
    await expect(card).toHaveCount(0)
    expect(mac.log(thread).map(({ event }) => event)).toContainEqual(
      expect.objectContaining({ type: "approval.update", state: "approved" }),
    )

    await service.restart()
    await page.reload()
    await expect(view).toContainText("The deploy is done.")
    await expect(view.locator('[data-slot="thread-message"]')).toHaveText([
      "Run the deploy",
    ])
  })
})
