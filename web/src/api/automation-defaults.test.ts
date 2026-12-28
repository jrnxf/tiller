// The defaults of a new automation, for the page and the form (automations
// spec 5.13).
import { expect, test } from "bun:test"

import { newAutomationDefaults, type RunnerFact } from "./automation-defaults"

import type { ThreadSummary } from "@jrnxf/tiller/chat/protocol"

const mac = (id: string, open: boolean) =>
  ({ id, name: id, open, removed: false, heardAt: 1 }) satisfies RunnerFact

const thread = (runner: string, lastAt: number) =>
  ({
    runner,
    lastAt,
    provider: "claude",
    model: "",
    place: { folder: `/home/user/${runner}`, repository: "acme/web" },
  }) as ThreadSummary

const pick = (runners: RunnerFact[]) =>
  newAutomationDefaults({
    own: null,
    ownName: "",
    runners,
    providers: null,
    threads: [thread("laptop", 2), thread("studio", 1)],
    settings: { lastModels: {}, lastEfforts: {} } as never,
  }).defaults

// The bug: the Mac of the last thread was offline, so no sentence was read.
test("a new automation starts on a Mac that is online", () => {
  expect(pick([mac("laptop", true), mac("studio", true)])?.runner).toBe(
    "laptop",
  )
  expect(pick([mac("laptop", false), mac("studio", true)])).toMatchObject({
    runner: "studio",
    place: { folder: "/home/user/studio" },
  })
  expect(pick([mac("laptop", false), mac("studio", false)])?.runner).toBe(
    "laptop",
  )
})
