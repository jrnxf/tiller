// A Mac of the hub for the browser tests: the real runner core and the real
// line to the hub, with a driver that plays a script in place of an agent. So
// a page of the real hub starts, steers and stops real turns, and no model
// runs.
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { hubIdReader } from "@/platform/db/access"
import { createDb } from "@/platform/db/pool"
import { startRunner } from "@/runner/core/core"
import {
  makeFakeDriver,
  stoppedResult,
  type FakeDriver,
  type FakeStep,
} from "@/runner/drivers/fake"
import { openHubLine } from "@/runner/hub/line"
import { signIn } from "@/tests/support/sign-in"

import type { ProviderInfo } from "@jrnxf/tiller/chat/protocol"

import type { Mac, MacOptions } from "./mac-script"

/** The one agent of the Mac, ready to start a thread. */
const provider: ProviderInfo = {
  id: "claude",
  label: "Claude",
  kind: "claude",
  ready: true,
  models: [{ value: "opus", label: "Opus 5.5", efforts: [] }],
  defaultModel: "opus",
  modes: [{ value: "default", label: "Ask" }],
  defaultMode: "default",
}

/** Starts a Mac and its line. */
export async function startMac(options: MacOptions): Promise<Mac> {
  const { hub, name, script } = options
  const folder = mkdtempSync(join(tmpdir(), "e2e-mac-"))
  let newest: FakeDriver | null = null
  const runner = startRunner({
    folder,
    makeDriver: ({ sink }) => {
      newest = makeFakeDriver({
        sink,
        script: ({ kind, text }) => ({
          steps: [
            ...(kind === "start"
              ? ([
                  {
                    kind: "event",
                    event: {
                      type: "run.start",
                      model: "opus",
                      tools: [],
                      sessionId: "session-1",
                      resumed: false,
                    },
                  },
                  { kind: "saved", data: { sessionId: "session-1" } },
                ] satisfies FakeStep[])
              : []),
            ...script(text),
          ],
          result: { ...stoppedResult, status: "success", subtype: "success" },
        }),
      })
      return newest
    },
    processes: {
      startedAt: async () => null,
      bootedAt: async () => 0,
      end: async () => {},
    },
    keepAwake: { setTurns() {}, stop() {} },
  })
  const db = createDb(hub.databaseUrl)
  const [credential, id] = await Promise.all([
    signIn(db, { runner: runner.id }),
    hubIdReader(db)(),
  ]).finally(() => db.close())
  const paired = {
    url: hub.url,
    hub: { id, name: "Test hub" },
    credentialId: credential.id,
    credential: credential.secret,
    pairedAt: Date.now(),
  }
  const state = async () =>
    ({ state: "paired", url: hub.url, hub: paired.hub, line: false }) as const
  const line = openHubLine({
    core: runner,
    pairing: {
      state,
      pair: state,
      leave: async () => ({ state: "none" }),
      line: async () => paired,
      refuse: async () => {
        throw new Error("The hub refused the line of the test Mac.")
      },
      hubIdAt: async () => id,
      hubId: async () => id,
    },
    name,
    folder,
    providers: async () => [provider],
    log: () => {},
  })
  line.start()
  return {
    async start(text) {
      const thread = crypto.randomUUID()
      const receipt = await runner.command({
        id: crypto.randomUUID(),
        thread,
        type: "thread.create",
        runner: runner.id,
        place: {},
        provider: provider.id,
        model: "opus",
        permissionMode: "default",
        message: { id: crypto.randomUUID(), text },
      })
      if (receipt.state === "refused") throw new Error(receipt.reason.message)
      return thread
    },
    log: (thread) => runner.log(thread) ?? [],
    driver() {
      if (newest === null) throw new Error("No thread started on the Mac.")
      return newest
    },
    async stop() {
      await line.stop()
      await runner.stop()
      rmSync(folder, { recursive: true, force: true })
    },
  }
}
