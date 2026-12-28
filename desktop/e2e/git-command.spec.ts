// The hidden Electron check of the git command approval on the Mac. Value
// score: 70. A thread in a repository with a shell setting of its git config
// is refused until the owner approves the command, and only this level
// proves the whole path: the refusal gives a "Review" action, the screen
// reads the list through the bridge, and "Approve" sends the shown text and
// then starts the thread.

import { expect, test, type Page } from "@playwright/test"

import { startFakeRunner, type FakeRunner } from "../test/fake-runner"
import { startHiddenApp, type HiddenApp } from "./app"

import type { ServerResponse } from "node:http"

const FOLDER = "/home/user/code/notes-app"
const COMMAND = {
  key: "core.pager",
  file: `${FOLDER}/.git/config`,
  value: "bun scripts/pager.ts --color",
}

/** True after the fake runner took an approval of `COMMAND`. */
let approved = false

function listOf() {
  return {
    folder: FOLDER,
    commands: [
      {
        ...COMMAND,
        state: approved ? "approved" : "new",
        approvedAt: approved ? 0 : null,
        files: [
          {
            word: "scripts/pager.ts",
            path: `${FOLDER}/scripts/pager.ts`,
            kind: "file",
            hash: "ab".repeat(32),
            watched: true,
            changed: false,
          },
        ],
        placeholders: [],
        unread: false,
        before: [],
      },
    ],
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
const approvals = () => sent("POST", /^\/v1\/repository-commands$/)
const creates = () =>
  sent("POST", /^\/v1\/threads\/[^/]+\/commands$/).filter(
    (one) => JSON.parse(one.body).type === "thread.create",
  )

function json(response: ServerResponse, body: unknown) {
  response.writeHead(200, { "content-type": "application/json" })
  response.end(JSON.stringify(body))
}

test.beforeAll(async () => {
  runner = await startFakeRunner({
    threads: [],
    routes: [
      {
        method: "GET",
        path: /^\/v1\/repositories$/,
        handle: ({ response }) =>
          json(response, {
            repositories: [
              {
                id: FOLDER,
                folder: FOLDER,
                repository: null,
                trusted: true,
                addedAt: 0,
                trustedAt: 0,
                exists: true,
              },
            ],
          }),
      },
      {
        method: "GET",
        path: /^\/v1\/repository-commands$/,
        handle: ({ request, response }) => {
          const folder = new URL(
            request.path,
            "http://runner",
          ).searchParams.get("folder")
          json(response, folder === null ? { approvals: [] } : listOf())
        },
      },
      {
        method: "POST",
        path: /^\/v1\/repository-commands$/,
        handle: ({ response }) => {
          approved = true
          json(response, listOf())
        },
      },
      {
        // As `runner/thread/host.ts`: no thread while a shell setting waits
        // for its approval. Every other command goes on.
        method: "POST",
        path: /^\/v1\/threads\/([^/]+)\/commands$/,
        handle: ({ request, response }) => {
          const body = JSON.parse(request.body) as { id: string; type: string }
          json(
            response,
            body.type === "thread.create" && !approved
              ? {
                  command: body.id,
                  state: "refused",
                  reason: {
                    code: "git_command_unapproved",
                    message:
                      "The git setting core.pager of this repository runs a shell command that needs your approval. Approve it on the machine that runs the agents, or remove it from .git/config.",
                  },
                }
              : { command: body.id, state: "accepted" },
          )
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

test("a refused thread opens the approval, and Approve starts it", async () => {
  await page.goto("app://app/threads/new")
  await expect(page.locator("[data-slot=new-thread-repository]")).toContainText(
    "notes-app",
  )
  const field = page.getByRole("textbox", { name: "Task" })
  await field.fill("Fix the pager colors")
  await field.press("Enter")

  await page.locator("[data-slot=git-command-review]").click()
  const screen = page.locator("[data-slot=git-command-approval]")
  await expect(screen.locator("[data-slot=git-command-text]")).toContainText(
    COMMAND.value,
  )
  expect(creates()).toHaveLength(1)
  expect(approvals()).toHaveLength(0)

  await screen.locator("[data-slot=git-command-approve]").click()
  await page.waitForURL(/app:\/\/app\/threads\/(?!new)[^/]+$/)
  expect(approvals().map((one) => JSON.parse(one.body))).toEqual([
    {
      folder: FOLDER,
      commands: [
        {
          ...COMMAND,
          // The file as the screen read it: the runner refuses the approval
          // when it changed since.
          files: [
            {
              path: `${FOLDER}/scripts/pager.ts`,
              kind: "file",
              hash: "ab".repeat(32),
            },
          ],
        },
      ],
    },
  ])
  const second = creates()[1]
  expect(second?.at ?? 0).toBeGreaterThan(approvals()[0]?.at ?? Infinity)
})
