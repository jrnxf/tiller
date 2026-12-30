// Adds another machine to this device, and removes it (no server spec 5.7).
//
// The owner first names the machine at the home, on the home itself. Then the
// page may connect to it, and the pairing link of the machine gives this device
// a bearer there. No answer and no error text of this file holds the code or
// the bearer.
import {
  machineOriginSchema,
  machineOriginsSchema,
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
  pairVersionsSchema,
  sourceInfoSchema,
} from "@jrnxf/tiller/chat/protocol"
import { queryOptions } from "@tanstack/react-query"
import { z } from "zod"

import { PAIR_PATH, thisDeviceName, typedCode } from "../routes/sign-in"
import { api, toError, type ApiRequestError } from "./client"
import {
  dropMachine,
  keepMachine,
  otherMachines,
  saysSignedOut,
  withBearer,
  type MachineFacts,
} from "./other-machines"
import { onBlocked, reloadPage, wasBlocked } from "./page-policy"
import { protocolInfoQuery } from "./protocol-source"
import { queryClient } from "./queries"

/** A machine that is on answers in this time, also over a slow network. */
const ANSWER_MS = 10_000
/** A removal does not wait longer for a machine that is off. */
const REMOVE_MS = 6000

const LINK_KEY = "tiller-machine-link"

const redeemedSchema = z.object({ id: z.string(), credential: z.string() })

/** The origins that the page of the home may connect to. */
export const machineOriginsQuery = queryOptions({
  queryKey: ["machine-origins"],
  queryFn: async () =>
    machineOriginsSchema.parse(await api.get("/v1/door/machines")).machines,
})

/**
 * How to run a command of the runner on a machine. The app puts the runner in
 * a folder that is not on the PATH, so the bare name is not found there.
 */
export const runThere = (command: string) =>
  `run “./tiller-runner ${command}” there, in “~/.tiller/runner/versions/<version>/”`

const works = (one: MachineFacts) => !one.signedOut && !one.replaced

/** The machine and the code of a pairing link, or null for another text. */
export function readPairingLink(
  typed: string,
): { origin: string; code: string } | null {
  const text = typed.trim()
  const link = text.includes("://") ? text : `https://${text}`
  if (!URL.canParse(link)) return null
  const url = new URL(link)
  const origin = machineOriginSchema.safeParse(url.origin)
  const code = typedCode(url.hash)
  if (!origin.success || url.pathname !== PAIR_PATH || code === "") return null
  return { origin: origin.data, code }
}

/** The link that waited for a reload of the page, once. */
let waitingLink: string | null | undefined
export function linkAfterReload(): string | null {
  if (waitingLink !== undefined) return null
  try {
    waitingLink = window.sessionStorage.getItem(LINK_KEY)
    window.sessionStorage.removeItem(LINK_KEY)
  } catch {
    waitingLink = null
  }
  return waitingLink
}

const plain = (init: RequestInit = {}): RequestInit => ({
  ...init,
  credentials: "omit",
  redirect: "error",
  referrerPolicy: "no-referrer",
  cache: "no-store",
  signal: AbortSignal.timeout(ANSWER_MS),
})

/** Ends a pairing that this device cannot keep. */
async function giveBack(origin: string, credential: string) {
  await withBearer(origin, credential, `${origin}/v1/devices/current`, {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    signal: AbortSignal.timeout(ANSWER_MS),
  }).catch(() => undefined)
}

function pairingWords(error: ApiRequestError, host: string): string {
  switch (error.code as string) {
    case "pairing_invalid":
      return "This code does not work. It may be used or ended. Ask the machine for a new link."
    case "pairing_limit":
    case "redeem_limit":
      return "Too many tries. Wait a minute, then try again."
    default:
      return `${host} could not pair this device. Try again.`
  }
}

/**
 * The first request to the machine. The browser does not say why one failed,
 * so this finds out what the page can know. `reload`: only the policy of this
 * page stops it, and a new load has the new one.
 */
async function readVersions(
  origin: string,
  home: string,
): Promise<Response | "reload"> {
  const { host } = new URL(origin)
  try {
    return await fetch(`${origin}/v1/pair/versions`, plain())
  } catch {
    const blocked = await wasBlocked(origin)
    const listed = await queryClient
      .fetchQuery({ ...machineOriginsQuery, staleTime: 0, retry: false })
      .catch(() => null)
    if (listed === null) {
      throw new Error(`${home} does not answer, and it must allow ${host}.`)
    }
    if (!listed.includes(origin)) {
      throw new Error(
        `${home} does not know this machine. Add it in the tiller app on ${home}. Or ${runThere(`machine add ${origin}`)}.`,
      )
    }
    if (blocked) return "reload"
    throw new Error(
      `${host} does not answer. It must be on, this device must be on its network, and it must know its home. To set its home, ${runThere(`home ${window.location.origin}`)}.`,
    )
  }
}

/**
 * Pairs this device with the machine of a pairing link, and gives its name.
 * Null: the page loads again and then goes on. An error has words for the
 * owner.
 */
export async function addMachine(
  typed: string,
  /** The name of the home. */
  home: string,
): Promise<string | null> {
  const link = readPairingLink(typed)
  if (link === null) {
    throw new Error(
      "Paste the whole pairing link, such as https://build.example.com/pair#K7M2-9QXA-P4TB.",
    )
  }
  const { origin, code } = link
  const { host } = new URL(origin)
  if (origin === window.location.origin) {
    throw new Error(`This is the link of ${home}, which has this page.`)
  }
  const here = otherMachines.all().find((one) => one.origin === origin)
  if (here !== undefined && works(here)) {
    throw new Error(`${here.name} is here already.`)
  }

  const answer = await readVersions(origin, home)
  if (answer === "reload") {
    try {
      window.sessionStorage.setItem(LINK_KEY, typed)
    } catch {
      // The owner pastes the link again.
    }
    if (await reloadPage(origin)) return null
    window.sessionStorage.removeItem(LINK_KEY)
    throw new Error("Close tiller and open it again, then add the machine.")
  }
  const said = pairVersionsSchema.safeParse(
    await answer.json().catch(() => null),
  )
  // A runner from before this path, or no runner.
  if (!answer.ok || !said.success) {
    throw new Error(`Update tiller on ${host}, then try again.`)
  }
  const { min, max } = said.data.versions
  if (PROTOCOL_VERSION > max) {
    throw new Error(
      `tiller on ${host} is too old for this page. Update it there, then try again.`,
    )
  }
  if (PROTOCOL_VERSION < min) {
    throw new Error(
      `This page is too old for ${host}. Update tiller on ${home}, load the page again, then try again.`,
    )
  }

  const redeemed = await fetch(
    `${origin}/v1/pair/redeem`,
    plain({
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        code,
        kind: "device",
        client: "browser",
        name: thisDeviceName(),
      }),
    }),
  ).catch(() => null)
  if (redeemed === null) {
    throw new Error(`${host} stopped answering. Ask it for a new link.`)
  }
  if (!redeemed.ok) {
    throw new Error(pairingWords(await toError(redeemed), host))
  }
  const device = redeemedSchema.safeParse(
    await redeemed.json().catch(() => null),
  )
  if (!device.success) {
    throw new Error(`${host} gave an answer that this page does not know.`)
  }
  const { id, credential } = device.data

  const refuse = async (words: string): Promise<never> => {
    await giveBack(origin, credential)
    throw new Error(words)
  }
  const info = await readInfo(origin, credential)
  if (info === null) {
    return refuse(`${host} did not say which machine it is. Try again.`)
  }
  const own = await queryClient
    .ensureQueryData(protocolInfoQuery)
    .catch(() => null)
  if (own === null) return refuse(`${home} does not answer. Try again.`)
  if (own.id === info.id) {
    return refuse(`This is another address of ${home}, which has this page.`)
  }
  const same = otherMachines.all().find((one) => one.runner === info.id)
  // One that moved to a new address does not answer at its old one, and its
  // waiting messages go with it.
  if (same !== undefined && works(same) && (await answers(same))) {
    return refuse(
      `${same.name} is here already, at ${new URL(same.origin).host}. Remove it first.`,
    )
  }
  const kept = await keepMachine({
    origin,
    runner: info.id,
    name: info.name,
    device: id,
    credential,
  })
  if (!kept) {
    return refuse("This browser keeps no data for tiller, so it cannot stay.")
  }
  return info.name
}

/** Whether a machine of this device answers at the address of its record. */
async function answers({ key, origin }: MachineFacts): Promise<boolean> {
  try {
    const info = await otherMachines.at(key)?.fetch(`${origin}/v1/info`, {
      headers: { [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION) },
      cache: "no-store",
      signal: AbortSignal.timeout(ANSWER_MS),
    })
    return info?.ok === true
  } catch {
    return false
  }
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

/**
 * Removes a machine from this device. True: the machine dropped this device
 * too, with its bearer and its push subscription. False: it did not say so,
 * and only the parts on this device are gone.
 */
export async function removeMachine({
  key,
  runner,
  signedOut,
}: MachineFacts): Promise<boolean> {
  const machine = otherMachines.at(key)
  let ended = signedOut
  if (machine !== null) {
    try {
      const answer = await machine.fetch(
        `${machine.origin}/v1/devices/current`,
        {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          signal: AbortSignal.timeout(REMOVE_MS),
        },
      )
      ended = answer.status === 204 || (await saysSignedOut(answer))
    } catch {
      // It is off.
    }
  }
  await dropMachine(runner)
  // Each read of a machine has its key.
  queryClient.removeQueries({
    predicate: ({ queryKey }) => queryKey.includes(key),
  })
  return ended
}

// The owner added a machine on this device before, and the page still has a
// policy from before that: a saved page of the service worker. A new load
// repairs it, but never while the owner types.
onBlocked((origin) => {
  if (otherMachines.of(origin) === null) return
  const { activeElement } = document
  if (activeElement?.matches("input, textarea, [contenteditable]")) return
  void queryClient
    .fetchQuery({ ...machineOriginsQuery, staleTime: 0, retry: false })
    .then((listed) => (listed.includes(origin) ? reloadPage(origin) : false))
    .catch(() => undefined)
})
