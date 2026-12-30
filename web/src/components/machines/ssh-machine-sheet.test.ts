// The notices of a machine over SSH (desktop shell spec 5.26), for the
// machines that desktop/main/remote.test.ts proves the main process saves.
// A wrong notice sends the owner to remove a runner that is fine, or hides
// how to run the version of the app.

import { expect, test } from "bun:test"

import { machineNotices, serviceNote } from "./ssh-machine-sheet"

import type { RemoteMachine } from "../../../../desktop/contract"

const machine = (change: Partial<RemoteMachine>): RemoteMachine => ({
  id: "m1",
  host: "dev@build-box",
  os: "Linux",
  cpu: "x86_64",
  version: "0.1.0-pre.9",
  name: null,
  runnerId: "runner-1",
  state: "up",
  managed: "plain",
  agents: [],
  stopsAtLogout: false,
  logoutScope: null,
  atReboot: null,
  lostEnv: [],
  pushKey: "shared",
  homeVersion: null,
  fault: null,
  checkedAt: 0,
  ...change,
})

test("a runner of another version says to remove it and add the machine again, and a runner that the app did not start says only that", () => {
  // Reconnect after an app update keeps the version on the host.
  expect(machineNotices(machine({}), "0.1.0-pre.10")).toEqual([
    "dev@build-box runs runner 0.1.0-pre.9, and this app is 0.1.0-pre.10. To run 0.1.0-pre.10, remove the runner from the host, then add the machine again.",
  ])
  expect(machineNotices(machine({}), "0.1.0-pre.9")).toEqual([])
  // A runner that is down is still the version on the host.
  expect(
    machineNotices(
      machine({ state: "down", managed: null, runnerId: null }),
      "0.1.0-pre.10",
    ),
  ).toEqual([
    "dev@build-box runs runner 0.1.0-pre.9, and this app is 0.1.0-pre.10. To run 0.1.0-pre.10, remove the runner from the host, then add the machine again.",
  ])
  // Before the app knows its own version, no version notice shows.
  expect(machineNotices(machine({}), "")).toEqual([])
  // A runner outside the versions folder keeps the version that the app
  // installed, which is not the version that serves.
  expect(machineNotices(machine({ managed: "other" }), "0.1.0-pre.10")).toEqual(
    [
      "A runner that this app did not start serves dev@build-box. The app keeps it as it is.",
    ],
  )
})

// Bug: my server restarted, my nightly automation never ran again, and the app
// never said that it would not.
test("a host with automations says what a reboot does to them", () => {
  expect(machineNotices(machine({ atReboot: "stops" }))).toEqual([
    "The automations on dev@build-box stop at a reboot, until this app connects again.",
  ])
  // A service outlives a logout, so the logout notice would be false.
  const service = machine({ atReboot: "starts", stopsAtLogout: true })
  expect(machineNotices(service)).toEqual([])
  expect(serviceNote(service)).toBe(
    "tiller runs there as a service. It starts again after dev@build-box reboots.",
  )
})

// Bug: a job on my server finished, my phone said nothing, and Settings showed
// the runner as fine.
test("a host that sends no push to the phone says so, and what to do", () => {
  const own = machineNotices(machine({ pushKey: "own" }), "0.1.0-pre.9")
  expect(own).toHaveLength(1)
  expect(own[0]).toContain("Turn them off on that device")
  const service = machine({ pushKey: null, atReboot: "starts" })
  expect(machineNotices(service, "0.1.0-pre.9")).toHaveLength(1)
  // A Reconnect does not change an older runner: only the version notice shows.
  expect(machineNotices(service, "0.1.0-pre.10")).toHaveLength(1)
})
