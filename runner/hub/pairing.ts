// The hub pairing of a runner (sign-in spec 5.8, issue 09). The runner keeps
// the hub URL, the id and name of the hub, the runner credential and the
// time of the pairing in `hub.json` in its data folder: mode 0600, in the
// folder of mode 0700. The socket has the same guard, and a process that
// can use the socket can already run code on the Mac, so a Keychain item
// adds no wall (decision 6.2 item 6).
//
// The three `/v1/hub` paths of the socket call this module. Only the socket
// serves them, never the hub. No answer and no log line holds the
// credential or the pairing code.
//
// The line to the hub waits for the line client of the hub copy spec. Until
// then a pairing reads `paired` with the line closed.
//
// A refused line (sign-in issue 13, `check.ts`) writes `refused` in place of
// the pairing: the URL, the hub and the reason, with no credential. The
// runner then opens no line and sends the credential nowhere, until a new
// pairing. The threads of the runner stay. Before each line, the runner asks
// `GET /v1/info` of the URL (`hubIdAt`), so a credential that stays on disk
// goes only to a server that names the hub of the pairing.
import {
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
  redeemAnswerSchema,
  runnerHubPairSchema,
  runnerHubSchema,
  sourceInfoSchema,
  type RunnerHub,
  type RunnerHubPair,
} from "@jrnxf/tiller/chat/protocol"
import { randomUUID } from "node:crypto"
import { constants, readFileSync } from "node:fs"
import { chmod, mkdir, open, rename, rm, stat, unlink } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { z } from "zod"

/** The name of the file in the data folder of the runner. */
export const HUB_FILE = "hub.json"

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>

/** Why the runner stopped its line, as `GET /v1/hub` reports it. */
export type RefusedCode = "signin_required" | "hub_mismatch"

/**
 * The URL rule of `PUT /v1/hub`: `https:`, or `http:` on 127.0.0.0/8 or
 * `[::1]` only, never `localhost`. It gives the origin.
 */
const hubUrl = runnerHubPairSchema.shape.url

/** A pairing in `hub.json`. */
const pairedFileSchema = z.object({
  /**
   * The origin of the hub, such as `https://hub.example.com`. The rule of
   * `PUT /v1/hub`: a file with an `http:` URL on any other host holds no
   * hub, so the runner never sends its credential in clear text over the
   * network.
   */
  url: hubUrl,
  hub: z.object({ id: z.string().min(1), name: z.string() }),
  /** The public id of the runner credential on the hub. */
  credentialId: z.string(),
  /** `agr_…`. Never in an answer or a log line. */
  credential: z.string().startsWith("agr_"),
  /** Ms since the epoch. */
  pairedAt: z.number(),
})
export type PairedFile = z.infer<typeof pairedFileSchema>

/** A refused line in `hub.json`: no credential, so none can leave the Mac. */
const refusedFileSchema = z.object({
  url: hubUrl,
  hub: z.object({ id: z.string().min(1), name: z.string() }),
  refused: z.object({
    code: z.enum(["signin_required", "hub_mismatch"]),
    /** Ms since the epoch. */
    at: z.number(),
  }),
})
type RefusedFile = z.infer<typeof refusedFileSchema>

/** What `hub.json` holds. A refused file has no `credential` key. */
const hubFileSchema = z.union([pairedFileSchema, refusedFileSchema])
export type HubFile = z.infer<typeof hubFileSchema>

const isPaired = (file: HubFile | null): file is PairedFile =>
  file !== null && !("refused" in file)

/** A refused `PUT /v1/hub`, with the status and the code of the answer. */
export class HubPairingError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = "HubPairingError"
  }
}

export type HubPairing = {
  /** `GET /v1/hub`. */
  state(): Promise<RunnerHub>
  /**
   * `PUT /v1/hub`. Reads `GET /v1/info` of the URL, redeems the code and
   * writes `hub.json`. Throws a `HubPairingError`, and then writes nothing,
   * so the pairing of before stays.
   */
  pair(body: RunnerHubPair): Promise<RunnerHub>
  /**
   * `DELETE /v1/hub`. Deletes `hub.json` first, then tells the hub when it
   * can. A hub that cannot be reached keeps no pairing here.
   */
  leave(): Promise<RunnerHub>
  /**
   * What the line opens with: the pairing, or null when the runner has no
   * hub or its line was refused.
   */
  line(): Promise<PairedFile | null>
  /**
   * Stops the line of the pairing with this credential for good, until a
   * new pairing: `hub.json` keeps the URL, the hub and the reason, and
   * drops the credential. A pairing with another credential stays, so a
   * late answer to an old line cannot refuse a new pairing. The match is on
   * the `agr_…` secret of the file, which only the runner holds, not on the
   * id that the hub made.
   */
  refuse(code: RefusedCode, credential: string): Promise<RunnerHub>
  /**
   * The id that `GET /v1/info` of the URL names, or null when the URL gives
   * no hub or cannot be reached. The request carries no credential.
   */
  hubIdAt(url: string): Promise<string | null>
  /**
   * The id of the hub of `hub.json`, of a pairing or of a refused one, or
   * null with no hub. A refused file drops the credential but keeps the
   * hub, so a pairing again with the same hub keeps the files that wait for
   * it (hub copy issue 18).
   */
  hubId(): Promise<string | null>
}

export type HubPairingOptions = {
  /** The path of `hub.json`. */
  file: string
  /** The runner id of the store and the computer name of the Mac. */
  runner: { id: string; name: string }
  fetch?: Fetch
  log?: (message: string) => void
  /** An error line, on stderr by default. */
  error?: (message: string) => void
  /** How long one request to the hub may take. */
  timeoutMs?: number
}

const NONE: RunnerHub = { state: "none" }

/** The text of an error, for a log line. The URL of the hub holds no secret. */
function textOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The most bytes that the runner reads from one answer of a hub URL. */
const ANSWER_LIMIT = 64 * 1024

/**
 * The JSON body of an answer, or null when it is not JSON, cannot be read,
 * or holds more than `limit` bytes, which calls `cut`. The owner types the
 * URL, so it can name any server: the runner never reads an answer of any
 * size.
 */
export async function jsonOf(
  response: Response,
  limit = ANSWER_LIMIT,
  cut?: () => void,
): Promise<unknown> {
  const reader = response.body?.getReader()
  if (reader === undefined) return null
  // The header can say the size first, but only the read counts the bytes.
  if (Number(response.headers.get("content-length")) > limit) {
    await reader.cancel().catch(() => {})
    cut?.()
    return null
  }
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) {
        await reader.cancel().catch(() => {})
        cut?.()
        return null
      }
      chunks.push(value)
    }
    return JSON.parse(new TextDecoder().decode(Buffer.concat(chunks)))
  } catch {
    return null
  }
}

/** The answer of a hub path: the schema keeps only what it names. */
function answerOf(file: HubFile | null): RunnerHub {
  if (file === null) return NONE
  if (!isPaired(file)) {
    return runnerHubSchema.parse({
      state: "refused",
      url: file.url,
      code: file.refused.code,
    })
  }
  return runnerHubSchema.parse({
    state: "paired",
    url: file.url,
    hub: file.hub,
    line: false,
  })
}

/**
 * Reads `hub.json`, or null when the runner has no hub. It follows no link.
 * A file of another user, or one that is not a pairing, reads as no hub.
 * A file that others can read gets mode 0600, as the guard of the data
 * folder sets 0700 on a wider folder.
 */
export async function readHubFile(
  file: string,
  log: (message: string) => void = console.log,
): Promise<HubFile | null> {
  let handle
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === "ENOENT") return null
    log(`The runner cannot read ${file} (${code ?? textOf(error)}).`)
    return null
  }
  try {
    const info = await handle.stat()
    if (!info.isFile()) {
      log(`${file} is not a file. The runner reads no hub from it.`)
      return null
    }
    const uid = process.getuid?.()
    if (uid !== undefined && info.uid !== uid) {
      log(`${file} belongs to another user. The runner reads no hub from it.`)
      return null
    }
    const mode = info.mode & 0o777
    if (mode !== 0o600) {
      await handle.chmod(0o600)
      log(`${file} had mode ${mode.toString(8)}. The runner set 0600.`)
    }
    let body: unknown
    try {
      body = JSON.parse(await handle.readFile("utf8"))
    } catch {
      log(`${file} is not JSON. The runner reads no hub from it.`)
      return null
    }
    const parsed = hubFileSchema.safeParse(body)
    if (!parsed.success) {
      // The fixed rule only: the input can hold the credential.
      log(
        `${file} holds no pairing. The runner reads no hub from it. Its hub URL must be https, or http on 127.0.0.0/8 or [::1].`,
      )
      return null
    }
    // A group or other bit let another user read the credential until now.
    if ((mode & 0o077) !== 0 && isPaired(parsed.data)) {
      log(
        "Another user could read the runner credential. Pair this runner with the hub again.",
      )
    }
    return parsed.data
  } finally {
    await handle.close()
  }
}

/**
 * True while `hub.json` holds a pairing that no hub refused. The tool server
 * asks it for each start of an agent, so it is one small read. A file that
 * `readHubFile` does not take opens no line, and the tools then say so.
 */
export function hubIsPaired(file: string): boolean {
  try {
    const body: unknown = JSON.parse(readFileSync(file, "utf8"))
    return pairedFileSchema.safeParse(body).success
  } catch {
    return false
  }
}

/** Makes the folder of the file private: mode 0700, as the data folder. */
async function privateFolder(folder: string): Promise<void> {
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const info = await stat(folder)
  if ((info.mode & 0o777) !== 0o700) await chmod(folder, 0o700)
}

/**
 * Writes `hub.json` whole or not at all: a temp file in the same folder,
 * with mode 0600 before a byte of the credential goes in, then a rename.
 */
async function writeHubFile(file: string, value: HubFile): Promise<void> {
  const folder = dirname(file)
  await privateFolder(folder)
  const temp = join(folder, `.${basename(file)}.${randomUUID()}.tmp`)
  try {
    const handle = await open(temp, "wx", 0o600)
    try {
      // The umask can only narrow the mode of `open`. Set it all the same.
      await handle.chmod(0o600)
      await handle.writeFile(`${JSON.stringify(value)}\n`)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await rename(temp, file)
  } catch (error) {
    await rm(temp, { force: true })
    throw error
  }
}

/**
 * The code of an error answer of the hub, `{ error: { code } }`, or null.
 * It reads at most `limit` bytes of the body, cancels the rest, and calls
 * `cut` then.
 */
export async function hubCodeOf(
  response: Response,
  limit = ANSWER_LIMIT,
  cut?: () => void,
): Promise<string | null> {
  try {
    const body = (await jsonOf(response, limit, cut)) as {
      error?: { code?: unknown }
    } | null
    const code = body?.error?.code
    return typeof code === "string" ? code : null
  } catch {
    return null
  }
}

/**
 * A code that a server chose, for a log line: quoted, with no control or
 * format character (C0, DEL, C1, the bidi controls) and no line or
 * paragraph separator, then 64 characters at most. So a long code, a line
 * break or a bidi control cannot fill the log, fake a line of it, or turn
 * its text around.
 */
export function shownCode(code: string | null): string {
  return JSON.stringify(
    code === null
      ? null
      : Array.from(code.replaceAll(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ""))
          .slice(0, 64)
          .join(""),
  )
}

export function openHubPairing(options: HubPairingOptions): HubPairing {
  const { file, runner } = options
  const send = options.fetch ?? fetch
  const log = options.log ?? ((message: string) => console.log(message))
  const error = options.error ?? ((message: string) => console.error(message))
  const timeoutMs = options.timeoutMs ?? 10_000
  const read = () => readHubFile(file, log)

  // A refusal that `hub.json` could not record, by the credential that it
  // refused. `refuse()` then deletes the file, so a restart finds no
  // credential to send. While the file is gone, or still holds that
  // credential because the delete failed too, the runner acts as refused:
  // `line()` gives null and `GET /v1/hub` says `refused`, so no caller
  // sends the credential to that URL again. A restart forgets this, but the
  // line asks `GET /v1/info` first (`checkInfo` of `check.ts`): a server
  // that names another hub is refused again before the credential leaves.
  let unrecorded: { credential: string; next: RefusedFile } | null = null
  async function current(): Promise<HubFile | null> {
    const found = await read()
    if (
      unrecorded !== null &&
      (found === null ||
        (isPaired(found) && found.credential === unrecorded.credential))
    ) {
      return unrecorded.next
    }
    return found
  }

  // One change of the pairing at a time: two `PUT`s at once would each
  // redeem, and the second rename would keep a credential that the hub
  // replaced.
  let queue: Promise<unknown> = Promise.resolve()
  function serial<T>(change: () => Promise<T>): Promise<T> {
    const next = queue.then(change, change)
    queue = next.catch(() => undefined)
    return next
  }

  /**
   * A request to the hub. It follows no redirect: the code and the
   * credential go only to the URL that the owner gave.
   */
  function toHub(url: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers)
    headers.set(PROTOCOL_VERSION_HEADER, String(PROTOCOL_VERSION))
    return send(url, {
      ...init,
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    })
  }

  /** `DELETE /v1/runners/current` with the credential, when the hub answers. */
  async function tellHub(old: PairedFile): Promise<void> {
    try {
      const response = await toHub(`${old.url}/v1/runners/current`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${old.credential}` },
      })
      if (response.ok) {
        log(`The hub ${old.url} removed the access of this runner.`)
      } else {
        log(`The hub ${old.url} answered ${response.status} to the removal.`)
      }
    } catch (error) {
      log(`The hub ${old.url} could not be reached: ${textOf(error)}`)
    }
  }

  async function pair(body: RunnerHubPair): Promise<RunnerHub> {
    // The schema takes `https:`, or `http:` on 127.0.0.0/8 or `[::1]` only,
    // never `localhost`. A URL is the origin of the hub: the
    // link `https://<hub>/pair#…` that the app pastes gives the same one.
    const url = new URL(body.url).origin

    let info
    try {
      const response = await toHub(`${url}/v1/info`)
      info = response.ok
        ? sourceInfoSchema.safeParse(await jsonOf(response))
        : null
    } catch (error) {
      log(`The hub ${url} could not be reached: ${textOf(error)}`)
      throw new HubPairingError(
        502,
        "hub_unreachable",
        `${url} could not be reached.`,
      )
    }
    if (info === null || !info.success || info.data.kind !== "hub") {
      throw new HubPairingError(400, "not_a_hub", `${url} is not a hub.`)
    }
    const hub = { id: info.data.id, name: info.data.name }

    let response
    try {
      response = await toHub(`${url}/v1/pair/redeem`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code: body.code,
          kind: "runner",
          runner: { id: runner.id, name: runner.name },
        }),
      })
    } catch (error) {
      log(`The hub ${url} could not be reached: ${textOf(error)}`)
      throw new HubPairingError(
        502,
        "hub_unreachable",
        `${url} could not be reached.`,
      )
    }
    if (!response.ok) {
      const code = await hubCodeOf(response)
      log(
        `The hub ${url} refused the pairing: ${response.status} ${shownCode(code)}.`,
      )
      // The codes of a code that the owner can fix: pass them on.
      if (code === "pairing_invalid" || code === "pairing_limit") {
        throw new HubPairingError(
          response.status,
          code,
          code === "pairing_limit"
            ? "Too many wrong codes. Wait a minute."
            : "The code is wrong, used or ended. Make a new one.",
        )
      }
      throw new HubPairingError(
        502,
        "hub_refused",
        `${url} answered ${response.status}.`,
      )
    }
    const answer = redeemAnswerSchema.safeParse(await jsonOf(response))
    const credential = answer.success ? answer.data.credential : undefined
    if (
      !answer.success ||
      answer.data.kind !== "runner" ||
      credential === undefined ||
      !credential.startsWith("agr_")
    ) {
      throw new HubPairingError(
        502,
        "hub_refused",
        `${url} gave no runner credential.`,
      )
    }

    const old = await current()
    const next: PairedFile = {
      url,
      hub,
      credentialId: answer.data.id,
      credential,
      pairedAt: Date.now(),
    }
    try {
      await writeHubFile(file, next)
    } catch (error) {
      log(`The runner could not write ${file}: ${textOf(error)}`)
      throw new HubPairingError(
        500,
        "runner_failed",
        `The runner could not keep the pairing: ${textOf(error)}`,
      )
    }
    unrecorded = null
    log(`The runner paired with the hub ${hub.name} at ${url}.`)
    // The same hub replaced the old credential with the redeem (sign-in
    // spec 5.8). Another hub still holds one: remove it there. The old
    // credential goes only to its own URL: a new server at that URL with
    // another hub id is not the hub that holds it.
    // A refused file holds no credential to remove.
    if (isPaired(old) && old.url !== url) {
      void tellHub(old)
    }
    return answerOf(next)
  }

  async function hubIdAt(url: string): Promise<string | null> {
    try {
      const response = await toHub(`${url}/v1/info`)
      if (!response.ok) return null
      const info = sourceInfoSchema.safeParse(await jsonOf(response))
      return info.success && info.data.kind === "hub" ? info.data.id : null
    } catch {
      return null
    }
  }

  async function leave(): Promise<RunnerHub> {
    const old = await current()
    // The file goes first, so a hub that hangs or is gone keeps no pairing.
    await unlink(file).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    })
    unrecorded = null
    if (old !== null) {
      log(`The runner left the hub ${old.hub.name} at ${old.url}.`)
    }
    if (isPaired(old)) await tellHub(old)
    return NONE
  }

  async function refuse(
    code: RefusedCode,
    credential: string,
  ): Promise<RunnerHub> {
    const old = await current()
    if (!isPaired(old) || old.credential !== credential) {
      return answerOf(old)
    }
    const next: RefusedFile = {
      url: old.url,
      hub: old.hub,
      refused: { code, at: Date.now() },
    }
    // Before the write, so a write that fails still refuses the line.
    unrecorded = { credential, next }
    try {
      await writeHubFile(file, next)
    } catch (failure) {
      // A file that keeps the credential opens a line again after a
      // restart. A delete still works on a full disk.
      await unlink(file).then(
        () =>
          log(
            `The runner deleted ${file}, so no restart sends the credential. Pair this runner with the hub again.`,
          ),
        (failed: unknown) => {
          if ((failed as NodeJS.ErrnoException).code === "ENOENT") return
          error(
            `ERROR: The runner could not delete ${file} either: ${textOf(failed)}. The runner credential is still on disk. After a restart the runner sends it only to a server at ${old.url} that names the hub ${old.hub.name}. Pair this runner with the hub ${old.hub.name} again, which replaces the credential, or remove this runner on the hub.`,
          )
        },
      )
      throw failure
    }
    log(
      code === "hub_mismatch"
        ? `The server at ${old.url} is not the hub ${old.hub.name}. Unless the runner refused it before the connect, the server got the credential of this runner, with the upgrade of the line and with the check after a refused upgrade. The runner stops its tries. Pair this runner with the hub ${old.hub.name} again, which replaces the credential, or remove this runner on the hub.`
        : `The hub ${old.hub.name} at ${old.url} refused the credential of this runner. The runner stops its tries and keeps its threads. Pair this runner again.`,
    )
    return answerOf(next)
  }

  return {
    state: async () => answerOf(await current()),
    pair: (body) => serial(() => pair(body)),
    leave: () => serial(leave),
    line: async () => {
      const found = await current()
      return isPaired(found) ? found : null
    },
    refuse: (code, credential) => serial(() => refuse(code, credential)),
    hubIdAt,
    hubId: async () => (await current())?.hub.id ?? null,
  }
}
