// The hidden Electron check of the trust step on the runner's mark (thread
// screens issue 12). Value score: 80. The start of a thread in a new folder
// is a core flow, and only this level proves that the page sets the mark
// through the bridge before `thread.create`. Without it, the page trusted a
// folder in its own store, and the runner refused each first thread there.

import { expect, test, type Page } from "@playwright/test"

import { startFakeRunner, type FakeRunner } from "../test/fake-runner"
import { startHiddenApp, type HiddenApp } from "./app"

const NEW_REPO = "/home/user/code/new-repo"
const GONE_REPO = "/home/user/code/gone-repo"

/** The marks of the fake runner, as `runner/repositories/list.ts` keeps them. */
const marks: { folder: string; trusted: boolean }[] = []
/** The answer of the next `POST /v1/repositories`, when a check sets one. */
let nextAdd: { status: number; code: string; message: string } | null = null

function rowOf(mark: { folder: string; trusted: boolean }) {
  return {
    id: mark.folder,
    folder: mark.folder,
    repository: null,
    trusted: mark.trusted,
    addedAt: 0,
    trustedAt: mark.trusted ? 0 : null,
    exists: true,
  }
}

let runner: FakeRunner
let hidden: HiddenApp
let page: Page

/** The requests of one path and method that reached the runner. */
function sent(method: string, path: RegExp) {
  return runner.requests.filter(
    (one) => one.method === method && path.test(one.path),
  )
}
const adds = () => sent("POST", /^\/v1\/repositories$/)
const creates = () =>
  sent("POST", /^\/v1\/threads\/[^/]+\/commands$/).filter(
    (one) => JSON.parse(one.body).type === "thread.create",
  )

/** The folder dialog of the main process gives `folder`. */
async function dialogGives(folder: string) {
  await hidden.app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, folder)
}

async function chooseFolder(folder: string) {
  await dialogGives(folder)
  await page.locator("[data-slot=new-thread-repository]").click()
  await page.locator("[data-slot=new-thread-choose-folder]").click()
  await expect(page.locator("[data-slot=new-thread-repository]")).toContainText(
    folder.split("/").at(-1) ?? "",
  )
}

test.beforeAll(async () => {
  runner = await startFakeRunner({
    threads: [],
    routes: [
      {
        method: "GET",
        path: /^\/v1\/repositories$/,
        handle: ({ response }) => {
          response.writeHead(200, { "content-type": "application/json" })
          response.end(JSON.stringify({ repositories: marks.map(rowOf) }))
        },
      },
      {
        method: "POST",
        path: /^\/v1\/repositories$/,
        handle: ({ request, response }) => {
          const body = JSON.parse(request.body) as {
            folder: string
            trust: boolean
          }
          const answer = nextAdd
          nextAdd = null
          if (answer !== null) {
            response.writeHead(answer.status, {
              "content-type": "application/json",
            })
            response.end(
              JSON.stringify({ code: answer.code, message: answer.message }),
            )
            return
          }
          const mark = { folder: body.folder, trusted: body.trust }
          marks.push(mark)
          response.writeHead(200, { "content-type": "application/json" })
          response.end(JSON.stringify(rowOf(mark)))
        },
      },
      {
        // As `runner/thread/host.ts`: no thread in a folder with no mark.
        // Every other command goes on to the route of the fake runner.
        method: "POST",
        path: /^\/v1\/threads\/([^/]+)\/commands$/,
        handle: ({ request, response }) => {
          const body = JSON.parse(request.body) as {
            id: string
            type: string
            place?: { folder?: string }
          }
          const folder = body.place?.folder ?? ""
          const trusted = marks.some(
            (one) =>
              one.trusted &&
              (folder === one.folder || folder.startsWith(`${one.folder}/`)),
          )
          const receipt =
            body.type === "thread.create" && !trusted
              ? {
                  command: body.id,
                  state: "refused",
                  reason: {
                    code: "folder_untrusted",
                    message: "This folder is not trusted.",
                  },
                }
              : { command: body.id, state: "accepted" }
          response.writeHead(200, { "content-type": "application/json" })
          response.end(JSON.stringify(receipt))
        },
      },
    ],
  })
  hidden = await startHiddenApp({
    env: { TILLER_DESKTOP_RUNNER_SOCKET: runner.path },
  })
  ;({ page } = hidden)
})

test.afterAll(async () => {
  await hidden?.close()
  await runner?.stop()
})

test("a new folder gets the runner's mark before its first thread", async () => {
  await page.goto("app://app/threads/new")
  await chooseFolder(NEW_REPO)
  const field = page.getByRole("textbox", { name: "Task" })
  await field.fill("Add a README")
  await field.press("Enter")
  const trust = page.locator("[data-slot=new-thread-trust]")
  await expect(trust).toBeVisible()
  expect(adds()).toHaveLength(0)

  // "Cancel" keeps the draft, and sends nothing.
  await trust.getByRole("button", { name: "Cancel" }).click()
  await expect(trust).toBeHidden()
  await expect(field).toHaveText("Add a README")
  expect(adds()).toHaveLength(0)
  expect(creates()).toHaveLength(0)

  // "Trust and start" sets the mark, then makes the thread.
  await field.press("Enter")
  await trust.getByRole("button", { name: "Trust and start" }).click()
  await page.waitForURL(/app:\/\/app\/threads\/(?!new)[^/]+$/)
  expect(adds().map((one) => JSON.parse(one.body))).toEqual([
    { folder: NEW_REPO, trust: true },
  ])
  const [create] = creates()
  expect(create?.at ?? 0).toBeGreaterThan(adds()[0]?.at ?? Infinity)
  expect(JSON.parse(create?.body ?? "{}").place.folder).toBe(NEW_REPO)

  // The runner's list gives the folder to the next page, with its mark: no
  // dialog, and no second mark.
  await page.goto("app://app/threads/new")
  await expect(page.locator("[data-slot=new-thread-repository]")).toContainText(
    "new-repo",
  )
  await field.fill("Add a license")
  await field.press("Enter")
  await page.waitForURL(/app:\/\/app\/threads\/(?!new)[^/]+$/)
  expect(adds()).toHaveLength(1)
  expect(creates()).toHaveLength(2)
})

test("a folder that the runner cannot find starts no thread", async () => {
  await page.goto("app://app/threads/new")
  await chooseFolder(GONE_REPO)
  const field = page.getByRole("textbox", { name: "Task" })
  await field.fill("Fix the build")
  await field.press("Enter")
  nextAdd = {
    status: 400,
    code: "folder_missing",
    message: `${GONE_REPO} is not a folder on the machine that runs the agents.`,
  }
  const before = creates().length
  await page
    .locator("[data-slot=new-thread-trust]")
    .getByRole("button", { name: "Trust and start" })
    .click()
  await expect(
    page.getByText("This folder is not on this Mac. Choose another folder."),
  ).toBeVisible()
  await expect(field).toHaveText("Fix the build")
  expect(creates()).toHaveLength(before)
})

// Step 7 of the acceptance check: "Add a repository" sets the mark through
// the same bridge path, and the runner's list gives the new row.
test("Add a repository sets the runner's mark and shows the folder", async () => {
  const added = "/home/user/code/added-repo"
  await dialogGives(added)
  await page.goto("app://app/?settings=repositories")
  await page.locator("[data-slot=add-repository]").click()
  const trust = page.locator("[data-slot=add-repository-trust]")
  await expect(trust).toContainText(added)
  const before = adds().length
  await trust.getByRole("button", { name: "Trust and add" }).click()
  await expect(trust).toBeHidden()
  expect(
    adds()
      .slice(before)
      .map((one) => JSON.parse(one.body)),
  ).toEqual([{ folder: added, trust: true }])
  await expect(
    page.locator(`[data-slot=repository-row][data-repository="${added}"]`),
  ).toContainText("added-repo")
})
