import { expect, test, type Page } from "@playwright/test"

import {
  startDoorRunner,
  textStep,
  type DoorRunner,
  type DoorScript,
} from "./support/door"

type Steps = DoorScript["start"]

// A thread of a runner, from a paired browser at its door. The file has a
// runner of its own: one test restarts it.
test.describe.configure({ mode: "default" })

let runner: DoorRunner

const half = "The login form drops the last"
const whole = `${half} character of the password.`

/**
 * A reply that waits for the test in the middle of its text. Its first words
 * come right after the start of the step, as those of a real agent.
 */
const reply = (step: number): Steps => [
  { kind: "event", event: { type: "step.start", step, kind: "text" } },
  {
    kind: "live",
    // The runner holds back a word that has no end yet: it can be the start
    // of a token (runner/mcp/redact.ts).
    delta: { type: "text.delta", step, text: `${half} `, stored: false },
  },
  { kind: "hold" },
  ...textStep(step, whole).slice(1),
]

/** An approval that waits for its answer. */
const ask = (
  command: string,
  question: string,
  more: { effect?: string; fields?: { label: string; value: string }[] } = {},
): Steps => [
  {
    kind: "approval",
    request: {
      step: null,
      toolUseId: command,
      toolName: "Bash",
      input: { command },
      reason: null,
      question,
      effect: "",
      fields: [],
      body: null,
      calls: 1,
      ...more,
    },
  },
]

const approval: Steps = [
  ...ask("bun run deploy", "Run the deploy?"),
  ...textStep(1, "The deploy is done."),
]

/** A reply that fills more than a short window. */
const plan = Array.from(
  { length: 20 },
  (_, index) => `${index + 1}. Move the notes of day ${index + 1}.`,
).join("\n")

/** The call that starts subagent `step`, with `count` in the background. */
const subagent = (step: number, count: number): Steps => {
  const toolUseId = `subagent-${step}`
  const call = { step, toolName: "Agent", toolUseId }
  const input = { description: `Read part ${step}`, prompt: "Read it" }
  const ids = Array.from({ length: count }, (_, i) => `subagent-${i + 1}`)
  return [
    { type: "background.agents" as const, count, ids },
    { type: "step.start" as const, kind: "tool" as const, ...call },
    { type: "tool.input" as const, ...call, input },
    {
      type: "tool.result" as const,
      step,
      toolUseId,
      isError: false,
      output: "Async agent launched successfully.",
    },
    {
      type: "step.end" as const,
      step,
      kind: "tool" as const,
      status: "done" as const,
      durationMs: 5,
    },
  ].map((event) => ({ kind: "event", event }))
}

test.beforeAll(async () => {
  runner = await startDoorRunner({
    start: reply(1),
    resume: [],
    messages: [
      { has: "deploy", steps: approval },
      {
        has: "release",
        steps: [
          ...ask("git tag v2", "Make the tag?"),
          ...ask("git push --tags", "Push the tag?"),
        ],
      },
      {
        has: "clean up",
        steps: ask("rm -rf ~/projects", "Run the command?", {
          effect: Array.from({ length: 8 }, () => "It makes room.").join("\n"),
          fields: [{ label: "Command", value: "rm -rf ~/projects" }],
        }),
      },
      { has: "plan", steps: textStep(1, plan) },
      {
        has: "handbook",
        steps: [
          ...subagent(1, 1),
          { kind: "hold", until: "second" },
          ...subagent(2, 2),
          { kind: "hold", until: "answer" },
          ...textStep(3, plan),
        ],
      },
      // The steps of a thread never repeat a number.
      { has: "signup", steps: reply(2) },
      { has: "changelog", steps: textStep(2, "The changelog is done.") },
    ],
  })
})

test.afterAll(async () => {
  await runner?.stop()
})

/** Pairs the page, and gives the errors of its console. */
async function pair(page: Page): Promise<string[]> {
  const problems: string[] = []
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text())
  })
  page.on("pageerror", (error) => problems.push(error.message))
  await page.goto(await runner.pair())
  await expect(page).toHaveURL(`${runner.url}/`)
  return problems
}

/** What the log of a thread says of its turns, in order. */
async function story(thread: string): Promise<unknown[]> {
  return (await runner.log(thread)).flatMap((event) =>
    event.type === "user.message"
      ? [event.text]
      : event.type === "step.start"
        ? [`step ${event.step}`]
        : event.type === "result"
          ? [event.terminalReason]
          : [],
  )
}

// Value 65: Stop is a core control, and this key loses work when it goes
// wrong. Only a page has the order of the parts that read one press.
//
// The bugs: the Esc that closes the list of the field also stops the turn. A
// quick second Esc stops the turn of the queued message too.
//
// It runs before the first `release()`, which ends the holds of the file.
test("Esc in the field closes its list first, then stops one turn", async ({
  page,
}) => {
  await pair(page)
  // A thread that the list of the field can name.
  await runner.start("Say hello")
  const thread = await runner.start("Fix the login form")
  await page.locator(`[data-slot="thin-row"][data-thread="${thread}"]`).click()
  const view = page.locator('[data-slot="thread-view"]')
  await expect(view).toContainText(half)
  const field = page.getByRole("textbox", { name: "Message" })
  await field.fill("Check the signup form too")
  await page.keyboard.press("ControlOrMeta+Enter")
  await expect(view.getByText("1 queued for the next turn")).toBeVisible()

  await field.pressSequentially("Ask @hel")
  // The threads of the runner.
  const list = page.getByRole("listbox")
  await expect(list).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(list).toHaveCount(0)
  expect(await story(thread)).not.toContain("aborted_streaming")

  await page.keyboard.press("Escape")
  await expect.poll(() => story(thread)).toContain("step 2")
  await page.keyboard.press("Escape")
  // The runner has the next message, so it had that Esc too. The turn of the
  // queued message runs on. A reload right after the send loses nothing.
  await page.keyboard.press("ControlOrMeta+Enter")
  await expect(field).toHaveText("")
  await page.reload()
  await expect(view.getByText("1 queued for the next turn")).toBeVisible()
  expect(await story(thread)).toEqual([
    "Fix the login form",
    "step 1",
    "Check the signup form too",
    "aborted_streaming",
    "step 2",
  ])
})

// Value 70: the pencil takes a message out of the queue before the field has
// it, so a fault here loses words that exist nowhere else. The runner, the
// storage of the browser and the new page decide it together.
//
// The bug: a reload before the answer of the pencil lost the message.
//
// It runs before the first `release()`, which ends the holds of the file.
test("a queued message comes back to the field after a reload in the middle of its edit", async ({
  page,
}) => {
  await pair(page)
  const thread = await runner.start("Fix the login form")
  await page.locator(`[data-slot="thin-row"][data-thread="${thread}"]`).click()
  const view = page.locator('[data-slot="thread-view"]')
  await expect(view).toContainText(half)
  const field = page.getByRole("textbox", { name: "Message" })
  await field.fill("Check the signup form too")
  await page.keyboard.press("ControlOrMeta+Enter")
  await expect(view.getByText("1 queued for the next turn")).toBeVisible()

  // The runner does the first remove, and its answer never comes.
  const asked: unknown[] = []
  await page.route("**/commands", async (route) => {
    const body = route.request().postData() ?? ""
    if (!body.includes("queue.remove")) return route.continue()
    asked.push(JSON.parse(body))
    await (asked.length === 1 ? route.fetch() : route.continue())
  })
  await page.getByRole("button", { name: "Edit the queued message" }).click()
  await expect(view.getByText("1 queued for the next turn")).toHaveCount(0)
  await field.fill("And the footer")
  await page.reload()
  await expect(field).toHaveText(/^Check the signup form too\s*And the footer$/)
  expect(asked[1]).toEqual(asked[0])
})

// Value 95: the core promise of the app, on a thread. The page, the door and
// the runner core are all real, and each control crosses them all. No lower
// test shows a live reply on a page.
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
  const problems = await pair(page)
  // An old link names an agent in code. It opens the same page.
  await page.goto(`${runner.url}/?agent=echo`)
  await page.getByText("Pick a folder").click()
  await page.locator('[data-slot="new-thread-no-folder"]').click()
  await page.getByRole("textbox").fill("Fix the login form")
  // A runner that just started looks for its agents first, about a second.
  await expect(
    page.getByRole("button", { name: "Send", exact: true }),
  ).toBeEnabled()
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(/\/threads\/[0-9a-f-]{36}$/)
  const thread = new URL(page.url()).pathname.split("/").at(-1) ?? ""
  const view = page.locator('[data-slot="thread-view"]')
  const messages = view.locator('[data-slot="thread-message"]')
  await expect(view).toContainText(half)

  await page.reload()
  await expect(view).toContainText(half)
  await expect(messages).toHaveText(["Fix the login form"])

  // A message in a turn waits for the next one.
  await page.getByRole("textbox").fill("Check the signup form too")
  await page.keyboard.press("ControlOrMeta+Enter")
  await expect(view.getByText("1 queued for the next turn")).toBeVisible()
  await page.getByRole("button", { name: "Stop the turn" }).click()
  // The log takes a message when it comes. The stop ended the first turn, and
  // the message started one more turn.
  await expect
    .poll(() => story(thread))
    .toEqual([
      "Fix the login form",
      "step 1",
      "Check the signup form too",
      "aborted_streaming",
      "step 2",
    ])
  await expect(messages).toHaveText([
    "Fix the login form",
    "Check the signup form too",
  ])

  // The text of the stopped turn stays, and the new turn writes its own.
  await expect(view.getByText(half)).toHaveCount(2)
  await runner.release()
  await expect(view).toContainText(whole)
  await expect(page.locator('[data-slot="thread-state"]')).toHaveText("Done")
  expect(problems).toEqual([])
})

// Value 75: approve and deny are core controls, and a wrong approval runs a
// command on the machine. The unit test proves the rule on made-up times. Only
// a page proves that the card, its place on the screen and the field feed it.
//
// The bug: a second press of ⌘↵, or a press or a click at the moment when a
// card comes, approves a command that the owner did not read.
test("⌘↵ approves the card that stood there, and not the card that comes next", async ({
  page,
}) => {
  await pair(page)
  const thread = await runner.start("Make the release")
  const answers = async () =>
    (await runner.log(thread)).flatMap((event) =>
      event.type === "approval.update" ? [event.state] : [],
    )
  await page.locator(`[data-slot="thin-row"][data-thread="${thread}"]`).click()
  const card = page.locator('[data-slot="approval-card"]')
  await expect(card).toContainText("Make the tag?")
  // The next card gets a press and a click at the moment when it comes.
  await card.evaluate((first) => {
    const mac = /mac/i.test(navigator.platform)
    const observer = new MutationObserver(() => {
      const next = document.querySelector('[data-slot="approval-card"]')
      if (next === null || next === first) return
      observer.disconnect()
      next.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          metaKey: mac,
          ctrlKey: !mac,
          bubbles: true,
        }),
      )
      const approve = [...next.querySelectorAll("button")].find((button) =>
        button.textContent.startsWith("Approve"),
      )
      approve?.click()
      document.body.dataset.pressed = String(approve !== undefined)
    })
    observer.observe(document.body, { childList: true, subtree: true })
  })
  // The card takes a press once it stood for a second.
  await expect(async () => {
    await page.keyboard.press("ControlOrMeta+Enter")
    await expect(card).toContainText("Push the tag?", { timeout: 200 })
  }).toPass({ intervals: [100] })
  await expect(page.locator("body")).toHaveAttribute("data-pressed", "true")

  // The second card still waits, and takes a deny.
  await expect(async () => {
    await page.keyboard.press("ControlOrMeta+Backspace")
    await expect(card).toHaveCount(0, { timeout: 200 })
  }).toPass()
  expect(await answers()).toEqual(["approved", "denied"])
})

// Value 70: a wrong approval runs a command on the machine, and only a browser
// has the scroll and the buttons that stick over it.
//
// The bug: a long description of the agent pushed the command under the
// buttons, and ⌘↵ approved it.
test.describe("in a window that cuts the card", () => {
  test.use({ viewport: { width: 1440, height: 480 } })

  test("⌘↵ approves no command that is out of view", async ({ page }) => {
    await pair(page)
    const thread = await runner.start("Please clean up")
    await page
      .locator(`[data-slot="thin-row"][data-thread="${thread}"]`)
      .click()
    const card = page.locator('[data-slot="approval-card"]')
    const keyOf = (name: string) =>
      card.getByRole("button", { name }).locator("[aria-hidden]")
    // The keys of the card work: its time is over.
    await expect(keyOf("Deny")).toHaveCSS("opacity", "0.65")
    await expect(keyOf("Approve")).toHaveCSS("opacity", "0.3")
    await page.keyboard.press("ControlOrMeta+Enter")

    await card
      .getByText("rm -rf ~/projects")
      .evaluate((node) => node.scrollIntoView({ block: "nearest" }))
    await expect(keyOf("Approve")).toHaveCSS("opacity", "0.65")
    expect(
      (await runner.log(thread)).filter(
        (event) => event.type === "approval.update",
      ),
    ).toEqual([])
    await page.keyboard.press("ControlOrMeta+Enter")
    await expect(card).toHaveCount(0)
  })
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
    await pair(page)
    const thread = await runner.start("Write the plan")
    await expect
      .poll(() => story(thread))
      .toEqual(["Write the plan", "step 1", "completed"])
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

// Value 85: the phone answers for the machine. The approval must reach the
// agent, and a restart of the runner must lose neither the thread nor the
// pairing of the phone. It is the last test of the file.
//
// The bugs: Approve on the phone never reaches the agent, so the turn waits
// for good. After an update of the runner, the thread is empty, or the phone
// must pair again. A message in the queue lies over Approve and Deny, so no tap
// reaches them.
test.describe("on the phone", () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test("Approve lets the turn go on, and a restart of the runner keeps the thread", async ({
    page,
  }) => {
    test.setTimeout(60_000)
    await pair(page)
    const thread = await runner.start("Run the deploy")
    // The home list of the phone. A tap on its row opens the thread.
    await page
      .locator(`[data-slot="phone-card"][data-thread="${thread}"]`)
      .locator('[data-slot="phone-card-title"]')
      .click()
    const view = page.locator('[data-slot="thread-view"]')
    const card = view.locator('[data-slot="approval-card"]')
    await expect(card).toContainText("Run the deploy?")
    // The queue of the composer takes no tap from the card.
    await page.getByRole("textbox").fill("Write the changelog")
    await page.keyboard.press("ControlOrMeta+Enter")
    await expect(view.getByText("1 queued for the next turn")).toBeVisible()
    // The card takes a tap once it stood for half a second.
    await expect(async () => {
      await card
        .getByRole("button", { name: "Approve" })
        .click({ timeout: 1000 })
      await expect(card).toHaveCount(0, { timeout: 1000 })
    }).toPass()
    await expect(view).toContainText("The deploy is done.")
    await expect(view).toContainText("The changelog is done.")
    expect(await runner.log(thread)).toContainEqual(
      expect.objectContaining({ type: "approval.update", state: "approved" }),
    )

    await runner.restart()
    await page.reload()
    await expect(view).toContainText("The deploy is done.")
    await expect(view.locator('[data-slot="thread-message"]')).toHaveText([
      "Run the deploy",
      "Write the changelog",
    ])
  })
})

// Value 70: the fault hides the answer under the view, in a long thread
// with two subagents. Only a browser has the scroll and its late event.
//
// The bug: the room under the first subagent left in one frame as the second
// one came. The view took the shorter page for a reader who scrolls up.
test("a thread at its end follows on when a second subagent starts later", async ({
  page,
}) => {
  await pair(page)
  const lines = Array.from({ length: 40 }, (_, index) => `- part ${index}`)
  const thread = await runner.start(["Read the handbook", ...lines].join("\n"))
  await page.goto(`${runner.url}/threads/${thread}`)
  const rows = page.locator('[data-slot="thread-subagent"]')
  await expect(rows).toHaveCount(1)
  // The first row and its room are open by then: they take 220ms.
  await expect(rows).toContainText("1s")
  await runner.release("second")
  await expect(rows).toHaveCount(2)
  await expect(rows.last()).toBeInViewport({ ratio: 1 })
  await runner.release("answer")
  await expect(page.locator('[data-slot="thread-state"]')).toHaveText("Done")
  await expect(page.getByText("Move the notes of day 20.")).toBeInViewport()
})
