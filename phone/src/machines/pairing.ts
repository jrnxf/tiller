// Pairs this phone with a machine, and removes one.
//
// A code works one time. A scan can fire twice, a link can open twice, and
// React can mount a screen twice. So `pair` keeps the answer of each code that
// it sent, and gives that answer again. No answer holds the code or the
// credential.
import {
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
  pairVersionsSchema,
  sourceInfoSchema,
} from "@jrnxf/tiller/chat/protocol"
import { readPairingCode } from "@shared/access/pairing-code"
import { bearerFetch, saysSignedOut } from "@shared/machine/machine-fetch"
import { z } from "zod"

import type { Fetch } from "@jrnxf/tiller/chat/client"

import type { Machines } from "./store"

/** A machine that is on answers in this time, also over a slow network. */
const ANSWER_MS = 10_000
/** A removal does not wait longer for a machine that is off. */
const REMOVE_MS = 6000

/** Why a pairing failed. `machine`: its name, or its address before that. */
export type PairProblem = {
  why:
    /** The code is wrong, used or old. The machine does not say which. */
    | "code"
    | "too-many"
    | "off"
    | "not-tiller"
    /** This phone has the machine, and it works. */
    | "here"
    | "update-app"
    | "update-runner"
    /** The machine stopped after it got the code, so the code can be used. */
    | "lost"
    | "keychain"
    /** What waits for an older machine at the address did not go. */
    | "old-messages"
  machine: string
}

export type PairAnswer =
  | { ok: true; runner: string; name: string }
  | { ok: false; problem: PairProblem }

export type PairTarget = { origin: string; code: string }

export type Pairing = {
  pair(target: PairTarget): Promise<PairAnswer>
  /**
   * Removes a machine from this phone. False: the machine did not answer, so
   * this phone is still in its list. It rejects when the Keychain is closed.
   */
  remove(runner: string): Promise<boolean>
}

const redeemedSchema = z.object({ id: z.string(), credential: z.string() })
const refusalSchema = z.object({ code: z.string() })

const json = (response: Response): Promise<unknown> =>
  response.json().catch(() => null)

const plain = (init: RequestInit = {}): RequestInit => ({
  ...init,
  credentials: "omit",
  redirect: "error",
  cache: "no-store",
  signal: AbortSignal.timeout(ANSWER_MS),
})

async function answersAt({
  url,
  fetch,
}: {
  url: string
  fetch: Fetch
}): Promise<boolean> {
  const info = await fetch(
    `${url}/v1/info`,
    plain({
      headers: { [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION) },
    }),
  ).catch(() => null)
  return info?.ok === true
}

export function createPairing({
  machines,
  send,
  phoneName,
}: {
  machines: Machines
  send: Fetch
  /** The name of this phone in the list of the machine. */
  phoneName: string
}): Pairing {
  const withBearer = bearerFetch(send)
  /** The answer of each code that went out, and of each one on its way. */
  const answers = new Map<string, Promise<PairAnswer>>()

  async function pairOnce(
    { origin, code }: PairTarget,
    /** The code did not go out, so the owner can use it again. */
    unused: () => void,
  ): Promise<PairAnswer> {
    const { host } = new URL(origin)
    const no = (why: PairProblem["why"], machine = host): PairAnswer => ({
      ok: false,
      problem: { why, machine },
    })

    const here = machines
      .all()
      .find((one) => one.url === origin && !one.signedOut && !one.replaced)
    if (here !== undefined) {
      unused()
      return no("here", here.name)
    }

    const versions = await send(`${origin}/v1/pair/versions`, plain()).catch(
      () => null,
    )
    const said = pairVersionsSchema.safeParse(
      versions && (await json(versions)),
    )
    if (versions === null || !versions.ok || !said.success) {
      unused()
      return no(versions === null ? "off" : "not-tiller")
    }
    const { min, max } = said.data.versions
    if (PROTOCOL_VERSION < min || PROTOCOL_VERSION > max) {
      unused()
      return no(PROTOCOL_VERSION < min ? "update-app" : "update-runner")
    }

    const redeemed = await send(
      `${origin}/v1/pair/redeem`,
      plain({
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code,
          kind: "device",
          client: "phone-app",
          name: phoneName,
        }),
      }),
    ).catch(() => null)
    if (redeemed === null) return no("lost")
    if (!redeemed.ok) {
      const refusal = refusalSchema.safeParse(await json(redeemed))
      const why = refusal.data?.code
      if (why === "pairing_invalid") return no("code")
      if (redeemed.status === 429) {
        unused()
        return no("too-many")
      }
      return no("lost")
    }
    const device = redeemedSchema.safeParse(await json(redeemed))
    if (!device.success) return no("lost")
    const { id, credential } = device.data

    const giveBack = async (answer: PairAnswer) => {
      await end(origin, credential)
      return answer
    }
    const info = await readInfo(origin, credential)
    if (info === null) return giveBack(no("lost"))
    // The id of a runner is only a claim. A machine that still answers at its
    // own address does not lose its place to another address.
    const same = machines
      .open()
      .find((one) => one.runner === info.id && one.url !== origin)
    if (same !== undefined && (await answersAt(same))) {
      return giveBack(no("here", info.name))
    }
    if (!(await machines.clean({ runner: info.id, url: origin }))) {
      return giveBack(no("old-messages", info.name))
    }
    try {
      machines.keep({
        url: origin,
        runner: info.id,
        name: info.name,
        device: id,
        credential,
      })
    } catch {
      return giveBack(no("keychain", info.name))
    }
    return { ok: true, runner: info.id, name: info.name }
  }

  /** Takes this phone off the list of a machine. */
  async function end(
    origin: string,
    credential: string,
  ): Promise<Response | null> {
    return withBearer(
      origin,
      credential,
      `${origin}/v1/devices/current`,
      plain({
        method: "DELETE",
        headers: { "content-type": "application/json" },
      }),
    ).catch(() => null)
  }

  async function readInfo(origin: string, credential: string) {
    try {
      const answer = await withBearer(
        origin,
        credential,
        `${origin}/v1/info`,
        plain({
          headers: { [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION) },
        }),
      )
      return answer.ok ? sourceInfoSchema.parse(await answer.json()) : null
    } catch {
      return null
    }
  }

  /** False: the pairing of this answer is gone, so the answer is too old. */
  const isTrue = (answer: PairAnswer, origin: string) =>
    !answer.ok ||
    machines
      .all()
      .some(
        (one) =>
          one.runner === answer.runner &&
          one.url === origin &&
          !one.signedOut &&
          !one.replaced,
      )

  async function pair(target: PairTarget): Promise<PairAnswer> {
    // The runner ignores the case, the dashes and the spaces of a code.
    const code = readPairingCode(target.code) ?? target.code
    const key = `${target.origin}#${code}`
    const before = answers.get(key)
    if (before !== undefined) {
      const answer = await before
      if (isTrue(answer, target.origin)) return answer
      if (answers.get(key) === before) answers.delete(key)
      return pair(target)
    }
    const answer = pairOnce(target, () => answers.delete(key))
    answers.set(key, answer)
    return answer
  }

  return {
    pair,

    async remove(runner) {
      const facts = machines.all().find((one) => one.runner === runner)
      const machine = machines.open().find((one) => one.runner === runner)
      let ended = facts?.signedOut === true
      if (machine !== undefined) {
        const answer = await machine
          .fetch(`${machine.url}/v1/devices/current`, {
            method: "DELETE",
            headers: { "content-type": "application/json" },
            signal: AbortSignal.timeout(REMOVE_MS),
          })
          .catch(() => null)
        ended =
          answer !== null &&
          (answer.status === 204 || (await saysSignedOut(answer)))
      }
      await machines.drop(runner)
      return ended
    },
  }
}
