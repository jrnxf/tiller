import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test"
import { join } from "node:path"

import { startFakeService, type FakeService } from "../scripts/fake-service"
import { delayMs, deltaDelayMs, recording } from "./support/service"
import { signedInState } from "./support/session"

// Criterion 8: every run and every step is still in the UI after a restart.
// A restart stops the shared service of the other tests, so this file starts
// its own service, on its own port and its own database.
let service: FakeService

test.beforeAll(async () => {
  service = await startFakeService({
    recording,
    delayMs,
    deltaDelayMs,
    staticDir: join(import.meta.dirname, "../web/dist"),
  })
})

test.afterAll(async () => {
  await service.stop()
})

async function startRun(request: APIRequestContext): Promise<string> {
  // The service accepts a state change only with its own Origin.
  const response = await request.post(`${service.url}/api/runs`, {
    data: { agentId: "echo", input: "plan" },
    headers: { origin: new URL(service.url).origin },
  })
  expect(response.status()).toBe(201)
  const { run } = (await response.json()) as { run: { id: string } }
  return run.id
}

/** A finished reply shows its work closed: open each one to read its turns. */
async function openTimelines(page: Page): Promise<void> {
  const headers = page.locator("[data-slot=chain-of-thought-header]")
  await expect(headers.first()).toBeVisible()
  for (const header of await headers.all()) await header.click()
  // A step row shows its clock only on hover, so the text of the row under
  // the mouse has the clock. The rows move in under the header as the work
  // opens, so the hovered row differed between two reads. The mouse leaves
  // the transcript.
  await page.mouse.move(0, 0)
}

async function waitForState(
  request: APIRequestContext,
  runId: string,
  state: string,
): Promise<void> {
  await expect
    .poll(
      async () => {
        const response = await request.get(`${service.url}/api/runs/${runId}`)
        const { run } = (await response.json()) as { run: { state: string } }
        return run.state
      },
      { timeout: 30_000 },
    )
    .toBe(state)
}

test("every run and every step is still in the UI after a restart", async ({
  page,
}) => {
  test.setTimeout(90_000)
  // The browser holds the session of this service, and the requests of the
  // test go with the cookies of the page.
  await page.context().addCookies(signedInState(service.session).cookies)
  const { request } = page
  const [first, second] = await Promise.all([
    startRun(request),
    startRun(request),
  ])
  const runs = [first, second]
  await Promise.all(runs.map((id) => waitForState(request, id, "succeeded")))

  // What the UI shows before the restart: the turns of each run.
  const before = new Map<string, string[]>()
  for (const id of runs) {
    await page.goto(`${service.url}/runs/${id}`)
    await openTimelines(page)
    const steps = page.locator("[data-turn]")
    await expect(steps.first()).toBeVisible()
    before.set(id, await steps.allInnerTexts())
  }
  expect(before.get(first)?.length).toBeGreaterThan(1)

  await service.restart()

  for (const id of runs) {
    await page.goto(`${service.url}/runs/${id}`)
    await expect(page.locator("[data-slot=run-view]")).toHaveAttribute(
      "data-run-state",
      "succeeded",
    )
    await openTimelines(page)
    // The same read as before the restart, so the texts compare as equals.
    await expect
      .poll(() => page.locator("[data-turn]").allInnerTexts())
      .toEqual(before.get(id))
  }
})
