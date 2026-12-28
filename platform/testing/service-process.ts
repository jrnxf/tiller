// Starts a service entry as its own process, for the tests that stop or kill
// the service. The entry prints `ready <url> recovered=<ids>` when it serves.
// The rest of its output goes to the test log.
import type { Subprocess } from "bun"

export type ServiceProcess = {
  readonly process: Subprocess<"ignore", "pipe", "inherit">
  readonly url: string
  /** The runs that the start recovered. */
  readonly recovered: string[]
}

/** A free port. The origin check of the service needs it before the start. */
export async function freePort(): Promise<number> {
  const probe = Bun.serve({ port: 0, fetch: () => new Response("") })
  const port = probe.port
  if (port === undefined) throw new Error("No free port")
  await probe.stop(true)
  return port
}

export async function spawnService(
  entry: string,
  env: Record<string, string | undefined>,
): Promise<ServiceProcess> {
  const child = Bun.spawn(["bun", entry], {
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "inherit",
  })
  const reader = child.stdout.getReader()
  const decoder = new TextDecoder()
  let text = ""
  for (;;) {
    const { value, done } = await reader.read()
    if (done) {
      throw new Error(`The service exited before it was ready:\n${text}`)
    }
    text += decoder.decode(value, { stream: true })
    const ready = /^ready (\S+) recovered=(\S*)$/m.exec(text)
    if (ready === null) continue
    process.stdout.write(text)
    void (async () => {
      for (;;) {
        const next = await reader.read().catch(() => null)
        if (next === null || next.done) return
        process.stdout.write(decoder.decode(next.value, { stream: true }))
      }
    })()
    return {
      process: child,
      url: ready[1] ?? "",
      recovered: (ready[2] ?? "").split(",").filter((id) => id !== ""),
    }
  }
}

/** Polls until `check` gives a value. */
export async function until<T>(
  what: string,
  check: () => Promise<T | null> | T | null,
  ms = 90_000,
): Promise<T> {
  const start = Date.now()
  for (;;) {
    const value = await check()
    if (value !== null) return value
    if (Date.now() - start > ms) throw new Error(`No ${what} after ${ms} ms.`)
    await Bun.sleep(50)
  }
}
