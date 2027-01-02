// The fake thread source (thread screens issue 01 item 1): the protocol
// paths of a runner, served from a log in memory, inside the page. The
// protocol client calls `fetch` here instead of the network, so the page
// runs the same client code as with a real runner. Only a dev or test
// build loads this module: `../protocol-source.ts` imports it behind
// `import.meta.env.DEV`, and the package check proves that the production
// bundle leaves it out (`FAKE_SOURCE_MARK`, in `./mark`).
//
// Each path family is one module. A later issue adds its module to
// `modules` with one line, and its fixtures as files of `./fixtures`.
import { readRequestVersion } from "@jrnxf/tiller/chat/protocol"

import { acpAgentsModule } from "./acp-agents"
import { attachmentsModule, seedFile } from "./attachments"
import { automationDraftModule } from "./automation-draft"
import { automationsModule } from "./automations"
import { diffModule } from "./diff"
import { filesModule, threadHomeModule, threadServersModule } from "./files"
import { automationRuns } from "./fixtures/automation-runs"
import { branches } from "./fixtures/branches"
import { cards } from "./fixtures/cards"
import { bugChild, childSteps, testsChild } from "./fixtures/child-steps"
import { noCancel, sendOff, takesFiles } from "./fixtures/controls"
import { cutRetry, cutWaits } from "./fixtures/cut-turns"
import { entryLimit } from "./fixtures/entry-limit"
import { failed } from "./fixtures/failed"
import { family } from "./fixtures/family"
import { folderOnly } from "./fixtures/folder-only"
import { fromPhone } from "./fixtures/from-phone"
import { ownerCases } from "./fixtures/owner-cases"
import { ownerGit, ownerGitZone } from "./fixtures/owner-git"
import { plans } from "./fixtures/plan"
import {
  panelChild,
  pullRequests,
  runningChild,
} from "./fixtures/pull-requests"
import { questions } from "./fixtures/questions"
import { receiptThreads } from "./fixtures/receipts"
import { reminderThreads } from "./fixtures/reminders"
import { review } from "./fixtures/review"
import { shownImages } from "./fixtures/shown-images"
import { splitTimer } from "./fixtures/split-timer"
import { stops } from "./fixtures/stops"
import { taskThreads } from "./fixtures/tasks"
import { untitled } from "./fixtures/untitled"
import { gitCommandsModule } from "./git-commands"
import { problem, type FakeModule } from "./http"
import { infoModule } from "./info"
import { limitsModule } from "./limits"
import { listModule } from "./list"
import { FAKE_SOURCE_MARK } from "./mark"
import { phoneModule } from "./phone"
import { providersModule } from "./providers"
import { repositoriesModule, setRepository, trustAll } from "./repositories"
import { searchModule } from "./search"
import { settingsModule } from "./settings"
import { makeFakeStore, runnerState, type FakeStore } from "./store"
import { threadModule } from "./thread"

import type { FakeFixture } from "./fixtures/lines"

export { FAKE_SOURCE_MARK }

/** The path families, in the order the source asks them. */
const modules: FakeModule[] = [
  infoModule,
  providersModule,
  listModule,
  threadModule,
  attachmentsModule,
  // The settings path of the runner (tools for threads issue 07).
  settingsModule,
  // The search of log text (thread protocol issue 14).
  searchModule,
  // The files of the @ list (thread screens issue 18).
  filesModule,
  // The diff of a changed file (review screen issue 01).
  diffModule,
  // The own folder of a thread with no folder (no-folder threads issue 03).
  threadHomeModule,
  // The web servers of a thread (thread protocol 5.33).
  threadServersModule,
  // The plan limits of the runner (more drivers issue 10).
  limitsModule,
  // The ACP agents of the owner (more drivers issue 11).
  acpAgentsModule,
  // The repository list and the trust marks (thread screens issue 12).
  repositoriesModule,
  // The approvals of the git shell settings (runner spec 5.11).
  gitCommandsModule,
  // A sentence into a draft of an automation (automations issue 12).
  automationDraftModule,
  // The list and the settings of the automations (no server issue 13).
  automationsModule,
  // The phone access of Settings (no server issue 05).
  phoneModule,
]

/** The fixture threads. */
export const fixtures: FakeFixture[] = [
  splitTimer,
  folderOnly,
  untitled,
  stops,
  pullRequests,
  panelChild,
  runningChild,
  ...cards,
  sendOff,
  noCancel,
  takesFiles,
  ...questions,
  ...plans,
  cutWaits,
  cutRetry,
  fromPhone,
  failed,
  // The owner label cases that no fixture above gives (desktop shell
  // issue 07).
  ...ownerCases,
  // The child steps of a turn (tools for threads issue 08).
  childSteps,
  bugChild,
  testsChild,
  // The size limit of an entry (thread protocol issue 15).
  entryLimit,
  // The owner's git buttons (owner git issue 05).
  ownerGit,
  ownerGitZone,
  // Each state of the review (review screen issue 01).
  review,
  // The background tasks of the agent (thread screens issue 13).
  ...taskThreads,
  ...reminderThreads,
  // The threads that automations started (automations issue 16).
  ...automationRuns,
  ...receiptThreads,
  // The images that the agent shows (spec of the images in replies).
  shownImages,
  // A parent with many children (thread family issue 03).
  ...family,
  // A thread with messages to branch from, and its branches.
  ...branches,
]

/** The id of the fake runner. */
export const FAKE_RUNNER_ID = "runner-fake-01"

export type FakeSource = {
  /** Answers one request, as the runner server does. */
  fetch(request: Request): Promise<Response>
  /** The memory of the source: a test writes entries and states here. */
  store: FakeStore
  /** Marks each folder, so a check starts a thread with no trust step. */
  trustAll(): void
  /** Gives a folder a mark and a setup script, for a dev check. */
  setRepository(
    folder: string,
    options: Parameters<typeof setRepository>[2],
  ): void
  mark: typeof FAKE_SOURCE_MARK
}

/** Writes a fixture into the store, at times before `now`. */
export function loadFixture(
  store: FakeStore,
  fixture: FakeFixture,
  now: number,
) {
  const { model, permissionMode } = fixture.start
  const state = runnerState(fixture.state, { model, permissionMode })
  store.create(fixture.id, {
    ...state,
    can: { ...state.can, ...fixture.can },
    ...(fixture.reason === undefined ? {} : { reason: fixture.reason }),
    ...(fixture.changes === undefined ? {} : { changes: fixture.changes }),
  })
  const first = fixture.lines[0]?.ago ?? 0
  store.append(
    fixture.id,
    { type: "thread.start", runner: store.runner, ...fixture.start },
    { at: now - (fixture.startedAgo ?? first) },
  )
  for (const line of fixture.lines) {
    store.append(fixture.id, line.event, {
      ...(line.turn === undefined ? {} : { turn: line.turn }),
      at: now - line.ago,
    })
  }
  if (fixture.gaps !== undefined) store.setGaps(fixture.id, fixture.gaps(now))
  for (const file of fixture.files ?? []) {
    seedFile(file.id, file.name, file.text, file.type)
  }
}

export function createFakeSource(
  options: { fixtures?: readonly FakeFixture[]; now?: number } = {},
): FakeSource {
  const store = makeFakeStore({ runner: FAKE_RUNNER_ID })
  const now = options.now ?? Date.now()
  for (const fixture of options.fixtures ?? fixtures) {
    loadFixture(store, fixture, now)
  }
  return {
    mark: FAKE_SOURCE_MARK,
    store,
    trustAll: () => trustAll(store),
    setRepository: (folder, options) => setRepository(store, folder, options),
    async fetch(request) {
      const url = new URL(request.url)
      if (url.pathname !== "/v1/info") {
        if (!url.pathname.startsWith("/v1/")) {
          return problem(404, "path_unknown", "No such path.")
        }
        const version = readRequestVersion(request.headers)
        if (!version.ok) {
          return problem(400, `version_${version.update}`, version.message)
        }
      }
      for (const module of modules) {
        const response = await module.handle(request, url, store)
        if (response !== null) return response
      }
      return problem(404, "path_unknown", "No such path.")
    },
  }
}
