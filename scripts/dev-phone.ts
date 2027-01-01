// `bun run dev:phone`: a throwaway runner for the phone app in the simulator,
// with the threads and the scripted agent of `bun run dev` (./dev-samples.ts).
// It prints a pairing link that the simulator can open (phone/README.md).
//
//   bun run dev:phone [--name Studio] [--alert-after 5] [--live]
//     [--stale-after 30] [--empty]
//
// Each line on stdin is a command, so a check can drive it through a pipe:
//
//   link     prints a new link. A code works one time, for 10m.
//   start <words>  starts a thread. A word of ./dev-samples.ts shows a case.
//   away     closes the door of the machine, as a Mac that sleeps.
//   back     opens it again.
//   devices  prints the phones that the machine knows.
//   forget   ends the pairing of each phone, as Remove in Settings does.
//   key      gives the machine a push key, as Settings of the Mac does. It has
//            one at the start.
//   no-key   takes the key away.
//   quit     stops the runner and removes its folder.
//
// Two of these are two machines. The runner is the one of the browser tests, so
// it never meets the runner of the owner, and it needs a build: `bun run build`.
// Its alerts go to the simulator and not to Apple (./dev-apple.ts).
import { join } from "node:path"
import { parseArgs } from "node:util"

import { startDoorRunner, type DoorRunner } from "../e2e/support/door"
import { startDevApple, throwawayAppleKey } from "./dev-apple"
import { addSamples, script } from "./dev-samples"

const { values } = parseArgs({
  options: {
    name: { type: "string", default: "Mac" },
    /** The seconds from an alert to its show, to close the app in between. */
    "alert-after": { type: "string", default: "5" },
    /** Shows the Live Activity too, through a Debug build in front. */
    live: { type: "boolean", default: false },
    /** The seconds until its counts are stale. The runner says 15m. */
    "stale-after": { type: "string" },
    /** Starts with no thread, so the counts can go back to 0. */
    empty: { type: "boolean", default: false },
  },
})

type Device = { id: string; name: string; client?: string }

async function printLink(runner: DoorRunner) {
  const link = new URL(await runner.pair())
  const code = link.hash.slice(1)
  console.log(`To paste: ${link.href}`)
  console.log(`To open:  tiller://pair?at=${link.host}&code=${code}`)
}

async function devices(runner: DoorRunner): Promise<Device[]> {
  const answer = (await runner.request("GET", "/v1/devices")) as {
    devices: Device[]
  }
  return answer.devices
}

const apple = await startDevApple(
  Number(values["alert-after"]),
  values.live
    ? {
        staleAfter:
          values["stale-after"] === undefined
            ? null
            : Number(values["stale-after"]),
      }
    : null,
)
// The runner starts with the environment of this process.
process.env.TILLER_RUNNER_APPLE_HOST = apple.host
const runner = await startDoorRunner(script, { name: values.name })
const giveKey = () =>
  runner.request("PUT", "/v1/push/apple-key", throwawayAppleKey())
const stopped = Promise.withResolvers<void>()
for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(name, () => stopped.resolve())
}

let comeBack: (() => void) | undefined
let away = Promise.resolve()

const commands: Record<string, (words: string) => unknown> = {
  link: () => printLink(runner),
  start: (words) => runner.start(words),
  away: () => {
    if (comeBack !== undefined) return
    const { promise, resolve } = Promise.withResolvers<void>()
    comeBack = resolve
    away = runner.offline(() => promise)
  },
  back: async () => {
    comeBack?.()
    comeBack = undefined
    await away
  },
  devices: async () => console.log(await devices(runner)),
  forget: async () => {
    for (const { id } of await devices(runner)) {
      await runner.request("DELETE", `/v1/devices/${id}`)
    }
  },
  key: giveKey,
  "no-key": () => runner.request("DELETE", "/v1/push/apple-key"),
  quit: () => stopped.resolve(),
}

async function listen() {
  for await (const line of console) {
    const [word = "", ...words] = line.trim().split(" ")
    if (word === "") continue
    try {
      const command = commands[word]
      if (command === undefined) {
        console.log(`The commands: ${Object.keys(commands).join(", ")}`)
        continue
      }
      await command(words.join(" "))
      console.log(`${word}: done`)
    } catch (error) {
      console.error(error)
    }
  }
}

try {
  await giveKey()
  if (!values.empty) await addSamples(runner)
  console.log(`${values.name} runs at ${runner.url}`)
  console.log("The simulator trusts it after this command:")
  console.log(
    `  xcrun simctl keychain booted add-root-cert ${join(runner.folder, "front.crt")}`,
  )
  await printLink(runner)
  void listen()
  await stopped.promise
} finally {
  comeBack?.()
  await runner.stop()
  apple.stop()
}
process.exit(0)
