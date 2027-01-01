// Sign-in and pairing (sign-in spec 5.5 to 5.8, 5.10 and 5.12): the bodies
// and answers of the access paths of a runner, on its socket and at its door.
// Only the schemas and the codes live here, so each app reads them with one
// client code.
//
// A secret leaves the runner one time: the credential, in the answer of a
// redeem. The lists and their rows, a pairing state and a device that used a
// pairing are plain objects, not loose ones. A parse drops each field that
// the schema does not name, so a stray `credential`, `digest` or `code` stays
// out of the state of the app. The real guard is what the runner sends.
// Dropping a field is how a reader ignores it (rule 7), so a newer optional
// field breaks no reader.
//
// A delete path answers 204 with no body.
import { z } from "zod"

/** The codes of the errors of sign-in (sign-in spec 5.12). The list only grows. */
export const ACCESS_REFUSAL = {
  /** 401: the request carries no valid credential, or an expired one. */
  signinRequired: "signin_required",
  /**
   * 400: the code is not a code of an open pairing. One code
   * for a wrong, a used and an ended code, so the answer tells nothing.
   */
  pairingInvalid: "pairing_invalid",
  /** 429: too many failed redeems in the last minute. */
  pairingLimit: "pairing_limit",
} as const

/** What holds a credential: a device of the owner. */
const accessKindSchema = z.literal("device")

/** The programs that redeem a device pairing (sign-in spec 5.5 to 5.7). */
export const DEVICE_CLIENTS = ["browser", "mac-app", "phone-app"] as const
export type DeviceClient = (typeof DEVICE_CLIENTS)[number]

/**
 * The client of a device row, or `unknown` for a value that this reader does
 * not know. A row takes any text, so a client of a newer runner costs no row.
 */
export function deviceClientOf(value: string): DeviceClient | "unknown" {
  return DEVICE_CLIENTS.find((client) => client === value) ?? "unknown"
}

// A name prints in a terminal (`tiller devices list`) and in sentences of the
// app, such as "A new device paired: <name>." A control character (an escape
// sequence) could forge another row. A format character could reverse the
// text after the name (an unclosed U+202E) or make a name look blank (U+200B).
// A line or paragraph separator could break a line. So a name has none of
// these. The zero-width joiner (U+200D) stays: an emoji such as a family
// joins its parts with it.
const name = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine((value) => !/[\p{Cc}\p{Zl}\p{Zp}]|(?!\u200D)\p{Cf}/u.test(value), {
    message: "A name has no control, format or separator characters",
  })
/** A time in ms on the clock of the runner. */
const time = z.number()

/**
 * True for the host of a parsed URL that names this computer: `localhost`,
 * `[::1]` or 127.0.0.0/8. The URL parser writes an IPv4 address in its dotted
 * form (`127.1.` is `127.0.0.1`), so the check reads the parsed host, never
 * the raw text. It lowercases the host too. Another form of an IPv6 address,
 * `localhost.` with its trailing dot and a subdomain such as
 * `localhost.example.com` do not count.
 */
function isLoopbackHost(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname === "[::1]" ||
    /^127(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/.test(hostname)
  )
}

/**
 * True when a URL may carry a credential or a `Secure` cookie: `https:`, or
 * `http:` on a loopback host. Traffic to a loopback host never leaves the
 * computer, and Chromium treats such an origin as secure, so it keeps a
 * `Secure` cookie there. Safari does not, so a browser sign-in on loopback
 * `http:` works in Chromium only. On any other `http:` host, every browser
 * drops the `__Host-` cookie of the sign-in, and the network can read the
 * credential. Parsed with `new URL`, so userinfo such as
 * `http://localhost@evil.example` names the host `evil.example`.
 */
export function allowsOrigin(value: string | URL): boolean {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  if (url.protocol === "https:") return true
  return url.protocol === "http:" && isLoopbackHost(url.hostname)
}

/** The parsed URL, or null when the text is not a URL. */
function parsedUrl(value: string): URL | null {
  try {
    return new URL(value)
  } catch {
    return null
  }
}

/**
 * The link of a pairing, as the runner writes it from its public origin: the
 * rule of `allowsOrigin`, with no user name or password. A person opens it
 * in a browser.
 */
const httpLink = z.string().refine(
  (value) => {
    const url = parsedUrl(value)
    return (
      url !== null &&
      url.username === "" &&
      url.password === "" &&
      allowsOrigin(url)
    )
  },
  { message: "A pairing link is https, or http on a loopback host" },
)

// --- The pairings -------------------------------------------------------------

/** The device that a redeem made. Never its credential. */
export const pairedBySchema = z.object({
  id: z.uuid(),
  kind: accessKindSchema,
  name: z.string(),
  /** Read it with `deviceClientOf`. */
  client: z.string(),
})
export type PairedBy = z.infer<typeof pairedBySchema>

/** The states of a pairing that this reader knows. */
export const PAIRING_STATES = ["open", "used", "ended"] as const
export type PairingState = (typeof PAIRING_STATES)[number]

/** The state of a pairing, or `unknown` for a value of a newer runner. */
export function pairingStateOf(value: string): PairingState | "unknown" {
  return PAIRING_STATES.find((state) => state === value) ?? "unknown"
}

/**
 * The answer of `GET /v1/pairings/:id`. It holds no code: the device that
 * made the pairing has it already. `usedBy` is null until a redeem uses it.
 */
export const pairingStatusSchema = z.object({
  id: z.uuid(),
  kind: accessKindSchema,
  /** Read it with `pairingStateOf`. */
  state: z.string(),
  expiresAt: time,
  usedBy: pairedBySchema.nullable(),
})
export type PairingStatus = z.infer<typeof pairingStatusSchema>

// --- The redeem ---------------------------------------------------------------

/** The body of `POST /v1/pair/redeem` at the door. */
export const deviceRedeemSchema = z.looseObject({
  /** The code as typed: the runner ignores case, dashes and spaces. */
  code: z.string().min(1).max(64),
  kind: z.literal("device"),
  client: z.enum(DEVICE_CLIENTS),
  /** Such as "Safari on iPhone". */
  name,
})

/**
 * The answer of `POST /v1/pair/redeem`, and the only schema with a raw
 * credential. A browser gets no `credential` here: the runner sets it in the
 * `HttpOnly` cookie, so no script of the page can read it.
 */
export const redeemAnswerSchema = z.looseObject({
  /** The id of the new credential. It is public. */
  id: z.uuid(),
  kind: accessKindSchema,
  /** `agd_…`. Absent for a browser. */
  credential: z.string().min(1).optional(),
})
export type RedeemAnswer = z.infer<typeof redeemAnswerSchema>

// --- The access list ----------------------------------------------------------

/** One row of `GET /v1/devices`. It has no field for a secret. */
export const deviceRowSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  /** Read it with `deviceClientOf`. */
  client: z.string(),
  createdAt: time,
  lastUsedAt: time.nullable(),
  lastAddress: z.string().nullable(),
  /** No use for 30 days: the credential no longer works. */
  expired: z.boolean(),
  /** The device that asks. */
  current: z.boolean(),
})
export type DeviceRow = z.infer<typeof deviceRowSchema>

/** The answer of `GET /v1/devices`. */
export const deviceListSchema = z.object({
  devices: z.array(deviceRowSchema),
})
export type DeviceList = z.infer<typeof deviceListSchema>

// --- The pairing of a device with a runner, on its socket ---------------------

/**
 * The body of `POST /v1/pairings` on the socket of a runner (no server spec
 * 5.2). `origin` is the public origin of the door, for the link: `https:`, or
 * `http:` on a loopback host. It parses as its origin.
 */
export const runnerPairingCreateSchema = z.looseObject({
  origin: httpLink.transform((value) => new URL(value).origin).optional(),
})

/**
 * The answer of `POST /v1/pairings` on the socket of a runner, and the only
 * place that the code leaves it. The runner keeps only its digest.
 */
export const runnerPairingSchema = z.looseObject({
  /** For `GET` (a `pairingStatusSchema`) and `DELETE /v1/pairings/:id`. */
  id: z.uuid(),
  /** The 12 characters of the code, with no dashes. */
  code: z.string().min(1),
  /** `https://<origin>/pair#<code>`, or null when no origin is known. */
  link: httpLink.nullable(),
  expiresAt: time,
})
export type RunnerPairing = z.infer<typeof runnerPairingSchema>

/** One row of `GET /v1/devices` on the socket of a runner. */
export const runnerDeviceRowSchema = deviceRowSchema.extend({
  /** The last push that reached the device, or null with none. */
  lastPushAt: time.nullable(),
})
export type RunnerDeviceRow = z.infer<typeof runnerDeviceRowSchema>

/** The answer of `GET /v1/devices` on the socket of a runner. */
export const runnerDeviceListSchema = z.object({
  devices: z.array(runnerDeviceRowSchema),
})
export type RunnerDeviceList = z.infer<typeof runnerDeviceListSchema>

/**
 * The name of the event of `GET /v1/devices/events` on the socket of a
 * runner. One comes when the stream opens, and one for each new device. Its
 * data is `{}`: the reader reads the list again, so it also learns of a
 * device that paired while it was away.
 */
export const DEVICES_EVENT = "devices"

// --- The door of a runner, on its socket --------------------------------------

/** The port of the door until the owner picks another one. */
export const DOOR_PORT = 7717

/**
 * The states of the door of a runner (no server spec 5.1).
 * - off: the owner did not turn it on. Nothing listens.
 * - on: it listens on 127.0.0.1.
 * - port_taken: it is turned on, and another program holds its port. The
 *   runner tries again until the port is free.
 * - failed: it is turned on, and cannot listen for another reason. The runner
 *   tries again too.
 */
export const DOOR_STATES = ["off", "on", "port_taken", "failed"] as const
export type DoorState = (typeof DOOR_STATES)[number]

/** The answer of `GET /v1/door` and `PATCH /v1/door` on the socket. */
export const doorSchema = z.object({
  /** What the owner set. `state` says what the door does. */
  on: z.boolean(),
  port: z.number().int(),
  /**
   * The public origin of the HTTPS front, such as
   * `https://mac.example.com`, or null when the owner gave none.
   */
  origin: z.string().nullable(),
  state: z.enum(DOOR_STATES),
})
export type Door = z.infer<typeof doorSchema>

/**
 * The body of `PATCH /v1/door`. A field that is absent stays. The door needs
 * an origin to be on. `origin` is `https:`, or `http:` on a loopback host,
 * and parses as its origin.
 */
export const doorPatchSchema = z.object({
  on: z.boolean().optional(),
  // Under 1024 needs root.
  port: z.number().int().min(1024).max(65_535).optional(),
  origin: httpLink
    .transform((value) => new URL(value).origin)
    .nullable()
    .optional(),
})
export type DoorPatch = z.infer<typeof doorPatchSchema>

/**
 * The results of the check of the public origin (no server spec 5.3).
 * - ok: this runner answered at the origin.
 * - off: the door does not listen, so nothing was asked.
 * - no_answer: no server answered in time, or the name has none.
 * - certificate: a device would not trust the certificate.
 * - other_server: a server answered, and it is not this runner.
 * - host_changed: the front reaches the door under another `Host`.
 */
export const DOOR_CHECK_RESULTS = [
  "ok",
  "off",
  "no_answer",
  "certificate",
  "other_server",
  "host_changed",
] as const

/** The answer of `POST /v1/door/check` on the socket. The body is empty. */
export const doorCheckSchema = z.object({
  result: z.enum(DOOR_CHECK_RESULTS),
  /** One sentence for the owner: what is wrong, or that it works. */
  message: z.string(),
})
export type DoorCheck = z.infer<typeof doorCheckSchema>

/**
 * What the `tailscale` command of the machine says.
 * - missing: the machine has no such command.
 * - failed: the command gave no answer that this runner knows.
 * - signed_out, stopped: Tailscale is not in use now.
 * - no_certificates: its network has no HTTPS certificates.
 * - no_port: other services use each HTTPS port that the runner tries.
 * - ready: it can serve the door, and does not do it now.
 * - serving: it serves the door at `origin`.
 */
export const TAILSCALE_STATES = [
  "missing",
  "failed",
  "signed_out",
  "stopped",
  "no_certificates",
  "no_port",
  "ready",
  "serving",
] as const

/** The answer of `GET /v1/door/tailscale` on the socket. */
export const doorTailscaleSchema = z.object({
  state: z.enum(TAILSCALE_STATES),
  /** The origin that it gives the door, in `ready` and `serving`. */
  origin: z.string().nullable(),
  /** What does the same in a terminal, in `ready`. */
  command: z.string().nullable(),
})
export type DoorTailscale = z.infer<typeof doorTailscaleSchema>

/**
 * The body of `POST /v1/door/tailscale` on the socket. With `on`, the runner
 * makes the rule of Tailscale Serve that sends the requests of a device to the
 * door. It then stores the address of the rule and turns the door on, unless
 * the owner stored another address. Without it, the runner removes the rule,
 * and the door that used its address goes off.
 */
export const doorServeBodySchema = z.object({ on: z.boolean() })

/** The answer. A `problem` is an answer too: the rule did not change. */
export const doorServeSchema = z.object({
  door: doorSchema,
  tailscale: doorTailscaleSchema,
  problem: z
    .object({
      /** What is wrong, for the owner. */
      message: z.string(),
      /** The page of Tailscale that solves it. */
      link: z.string().nullable(),
      /** What the owner runs in a terminal, where the runner may not. */
      command: z.string().nullable(),
    })
    .nullable(),
})
export type DoorServe = z.infer<typeof doorServeSchema>

// --- Several machines of one owner --------------------------------------------
// One machine is the home: its runner serves the page of the phone. The page
// reads each other machine at the door of that machine (no server spec 5.7).

/**
 * The origin of the door of a machine, as it stands in a header of another
 * machine: in the `connect-src` of the page, and in the CORS answer. The URL
 * parser takes a host such as `*` or `a;script-src`, which such a header would
 * read as more than one origin, so only a plain name or an IPv4 address counts.
 */
export const machineOriginSchema = httpLink
  .transform((value) => new URL(value).origin)
  .refine(
    (origin) => /^https?:\/\/[a-z\d][a-z\d.-]*(?::\d{1,5})?$/.test(origin),
    { message: "The host of a machine is a plain name or an IPv4 address" },
  )

/**
 * The answer of `GET /v1/push/keys` on the socket: the key pair that signs the
 * pushes. Only a program of the owner reads it, to give it to another machine.
 */
export const pushKeysSchema = z.object({
  publicKey: z.string().min(1).max(200),
  privateKey: z.string().min(1).max(200),
})
export type PushKeys = z.infer<typeof pushKeysSchema>

/** The body of `PUT /v1/home` on the socket. A field that is absent stays. */
export const homePatchSchema = z.object({
  /** The origin of the home. Null: no page of another origin reads this one. */
  home: machineOriginSchema.nullable().optional(),
  /** The key pair of the home. */
  push: pushKeysSchema.optional(),
  /**
   * The owner removes this machine from the home. It forgets the home, the key
   * pair of the home and the subscriptions of its page. No other field counts.
   */
  leave: z.literal(true).optional(),
})
export type HomePatch = z.infer<typeof homePatchSchema>

/** The answer of `GET /v1/home` and `PUT /v1/home` on the socket. */
export const homeSchema = z.object({
  home: z.string().nullable(),
  /** The origin of the door of this machine, or null while it is off. */
  door: z.string().nullable(),
  /**
   * Whether this machine now signs with the pair of the request. `own`: it
   * keeps its own pair, because a device here has a subscription that was made
   * with it. Null: the request held no pair.
   */
  push: z.enum(["shared", "own"]).nullable(),
})
export type Home = z.infer<typeof homeSchema>

/**
 * One machine that the owner added to the home. `key` names who added it, such
 * as `ssh:<id>` for the Mac app, so a machine that moves replaces its row.
 */
export const doorMachineSchema = z.object({
  key: z.string().min(1).max(200),
  origin: machineOriginSchema,
})

/** The body of `PUT /v1/door/machines` on the socket. Null removes the row. */
export const doorMachinePutSchema = doorMachineSchema.extend({
  origin: machineOriginSchema.nullable(),
})
export type DoorMachinePut = z.infer<typeof doorMachinePutSchema>

/** The answer of `GET` and `PUT /v1/door/machines` on the socket. */
export const doorMachinesSchema = z.object({
  machines: z.array(doorMachineSchema),
})
export type DoorMachines = z.infer<typeof doorMachinesSchema>

/** The answer of `GET /v1/door/machines` at the door: the origins only. */
export const machineOriginsSchema = z.object({
  machines: z.array(z.string()),
})
export type MachineOrigins = z.infer<typeof machineOriginsSchema>
