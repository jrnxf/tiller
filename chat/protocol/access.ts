// Sign-in and pairing (sign-in spec 5.5 to 5.8, 5.10 and 5.12): the bodies
// and answers of the access paths of the hub, of `POST /v1/pair/redeem`, and
// of the three `/v1/hub` paths on the socket of a runner. Only the schemas
// and the codes live here, so each app reads them with one client code.
//
// A secret leaves the hub one time: the credential, in the answer of a
// redeem. The lists and their rows, a pairing state, a device that used a
// pairing and the hub state of a runner are plain objects, not loose ones.
// A parse drops each field that the schema does not name, so a stray
// `credential`, `digest` or `code` stays out of the state of the app. The
// real guard is what the hub and the runner send. Dropping a field is how a
// reader ignores it (rule 7), so a newer optional field breaks no reader.
//
// Each URL of a hub that a credential goes to as a bearer is `https:`, or
// `http:` on a loopback address (127.0.0.0/8 or `[::1]`, never `localhost`).
// The link of a pairing follows the rule of `allowsOrigin` instead, so it
// alone may use `http://localhost`.
//
// A delete path of the hub answers 204 with no body.
import { z } from "zod"

/** The codes of the errors of sign-in (sign-in spec 5.12). The list only grows. */
export const ACCESS_REFUSAL = {
  /** 401: the request carries no valid credential, or an expired one. */
  signinRequired: "signin_required",
  /** 403: a runner credential on a device path, or the reverse. */
  credentialKind: "credential_kind",
  /**
   * 400: the code is not a code of an open pairing of that kind. One code
   * for a wrong, a used and an ended code, so the answer tells nothing.
   */
  pairingInvalid: "pairing_invalid",
  /** 429: too many failed redeems in the last minute. */
  pairingLimit: "pairing_limit",
  /** 403: the runner id of `hello` is not the id of the credential. */
  runnerMismatch: "runner_mismatch",
} as const

/** What holds a credential: a device of the owner, or a runner. */
export const accessKindSchema = z.enum(["device", "runner"])
export type AccessKind = z.infer<typeof accessKindSchema>

/** The programs that redeem a device pairing (sign-in spec 5.5 to 5.7). */
export const DEVICE_CLIENTS = ["browser", "mac-app", "phone-app"] as const
export type DeviceClient = (typeof DEVICE_CLIENTS)[number]

/**
 * The client of a device row, or `unknown` for a value that this reader does
 * not know. A row takes any text, so a client of a newer hub costs no row.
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
/** A time in ms on the clock of the hub. */
const time = z.number()

/**
 * True for the host of a parsed URL that is an address of this computer:
 * 127.0.0.0/8 or `[::1]`. The URL parser writes an IPv4 address in its
 * dotted form (`127.1.` is `127.0.0.1`), so the check reads the parsed host,
 * never the raw text. Another form of an IPv6 address does not count.
 */
function isLoopbackAddress(hostname: string): boolean {
  return (
    hostname === "[::1]" ||
    /^127(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/.test(hostname)
  )
}

/**
 * True for the host of a parsed URL that names this computer: a loopback
 * address or `localhost`. The URL parser lowercases the host. `localhost.`
 * with its trailing dot and a subdomain such as `localhost.example.com` do
 * not count.
 */
function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || isLoopbackAddress(hostname)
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
 * The link of a pairing, as the hub writes it from `PUBLIC_ORIGIN`: the
 * rule of `allowsOrigin`, with no user name or password. A person opens it
 * in a browser.
 */
const hubLink = z.string().refine(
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

/**
 * The URL of a hub that a runner or the app sends a credential to: `https:`,
 * or `http:` on a loopback address (127.0.0.0/8 or `[::1]`), with no user
 * name or password. It parses as its origin. `localhost` does not count: it
 * can name both `127.0.0.1` and `[::1]`, so a second process on `[::1]` at
 * the port of a hub on `127.0.0.1` would get the credential.
 */
const hubUrl = z.string().transform((value, ctx) => {
  const url = parsedUrl(value)
  if (
    url !== null &&
    url.username === "" &&
    url.password === "" &&
    (url.protocol === "https:" ||
      (url.protocol === "http:" && isLoopbackAddress(url.hostname)))
  ) {
    return url.origin
  }
  ctx.issues.push({
    code: "custom",
    input: value,
    message:
      "A hub URL is https, or http on 127.0.0.0/8 or [::1], with no user name or password",
  })
  return z.NEVER
})

// --- The pairings -------------------------------------------------------------

/** The body of `POST /v1/pairings`. */
export const pairingCreateSchema = z.looseObject({ kind: accessKindSchema })
export type PairingCreate = z.infer<typeof pairingCreateSchema>

/**
 * The answer of `POST /v1/pairings`. The device that made the pairing shows
 * the code and the link. The hub keeps only the digest of the code.
 */
export const pairingSchema = z.looseObject({
  id: z.uuid(),
  kind: accessKindSchema,
  /** The 12 characters of the code, with no dashes. */
  code: z.string().min(1),
  /**
   * `https://<hub>/pair#<code>`, or `http:` on a loopback host for a hub
   * on this computer. The code sits in the fragment.
   */
  link: hubLink,
  expiresAt: time,
})
export type Pairing = z.infer<typeof pairingSchema>

/** The device or the runner that a redeem made. Never its credential. */
export const pairedBySchema = z.object({
  id: z.uuid(),
  kind: accessKindSchema,
  name: z.string(),
  /** The client of a device, or `runner`. Read it with `deviceClientOf`. */
  client: z.string(),
})
export type PairedBy = z.infer<typeof pairedBySchema>

/** The states of a pairing that this reader knows. */
export const PAIRING_STATES = ["open", "used", "ended"] as const
export type PairingState = (typeof PAIRING_STATES)[number]

/** The state of a pairing, or `unknown` for a value of a newer hub. */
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

/** The body of `POST /v1/pair/redeem` for a device. */
export const deviceRedeemSchema = z.looseObject({
  /** The code as typed: the hub ignores case, dashes and spaces. */
  code: z.string().min(1).max(64),
  kind: z.literal("device"),
  client: z.enum(DEVICE_CLIENTS),
  /** Such as "Safari on iPhone". The owner can rename it. */
  name,
})

/**
 * The body of `POST /v1/pair/redeem` for a runner. The hub binds the
 * credential to `runner.id`, the runner id of the runner spec.
 */
export const runnerRedeemSchema = z.looseObject({
  code: z.string().min(1).max(64),
  kind: z.literal("runner"),
  runner: z.looseObject({ id: z.string().min(1).max(36), name }),
})

/** The body of `POST /v1/pair/redeem`. */
export const redeemSchema = z.discriminatedUnion("kind", [
  deviceRedeemSchema,
  runnerRedeemSchema,
])
export type Redeem = z.infer<typeof redeemSchema>

/**
 * The answer of `POST /v1/pair/redeem`, and the only schema with a raw
 * credential. A browser gets no `credential` here: the hub sets it in the
 * `HttpOnly` cookie, so no script of the page can read it.
 */
export const redeemAnswerSchema = z.looseObject({
  /** The id of the new credential. It is public. */
  id: z.uuid(),
  kind: accessKindSchema,
  /** `agd_…` or `agr_…`. Absent for a browser. */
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

/** The body of `PATCH /v1/devices/:id`. The answer is the new row. */
export const deviceRenameSchema = z.looseObject({ name })
export type DeviceRename = z.infer<typeof deviceRenameSchema>

/** One row of `GET /v1/runners/access`. It has no field for a secret. */
export const runnerAccessRowSchema = z.object({
  /** The runner id, which `DELETE /v1/runners/:id/access` takes. */
  runner: z.string().min(1),
  name: z.string(),
  pairedAt: time,
  lastUsedAt: time.nullable(),
  lastAddress: z.string().nullable(),
  /** No use for 30 days: the credential no longer works. */
  expired: z.boolean(),
  /** The line of the runner is open now. */
  lineOpen: z.boolean(),
})
export type RunnerAccessRow = z.infer<typeof runnerAccessRowSchema>

/** The answer of `GET /v1/runners/access`. */
export const runnerAccessListSchema = z.object({
  runners: z.array(runnerAccessRowSchema),
})
export type RunnerAccessList = z.infer<typeof runnerAccessListSchema>

// --- The hub of a runner, on its socket ---------------------------------------

/**
 * The answer of `GET /v1/hub`, `PUT /v1/hub` and `DELETE /v1/hub` on the
 * socket of a runner (sign-in spec 5.8). Only the socket serves them.
 * - none: the runner has no hub.
 * - paired: `line` says whether the line is open now.
 * - refused: the runner stopped its tries and keeps its threads. `code`
 *   says why, and the app reads it to say what to do:
 *   - `signin_required`: the hub refused the line. "Pair again."
 *   - `hub_mismatch`: the hub has another id than the one that the runner
 *     paired with. "Pair again."
 *   - `runner_mismatch`: the hub closed with 4403. "Pair again."
 *   - `version_runner`: the hub closed with 4426. "Update the runner."
 *   - `version_hub`: `welcome` named a version that the runner does not
 *     speak, or no hub id. "Update the hub." The pairing stays.
 *   A reader treats a code that it does not know as a refusal.
 */
export const runnerHubSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("none") }),
  z.object({
    state: z.literal("paired"),
    url: hubUrl,
    hub: z.object({ id: z.string().min(1), name: z.string() }),
    line: z.boolean(),
  }),
  z.object({
    state: z.literal("refused"),
    url: hubUrl,
    code: z.string(),
  }),
])
export type RunnerHub = z.infer<typeof runnerHubSchema>

/**
 * The body of `PUT /v1/hub`. The runner reads `GET /v1/info` of the URL,
 * redeems the code, keeps its credential and opens the line.
 */
export const runnerHubPairSchema = z.looseObject({
  url: hubUrl,
  code: z.string().min(1).max(64),
})
export type RunnerHubPair = z.infer<typeof runnerHubPairSchema>

// --- The pairing of a device with a runner, on its socket ---------------------

/**
 * The body of `POST /v1/pairings` on the socket of a runner (no server spec
 * 5.2). `origin` is the public origin of the door, for the link: `https:`, or
 * `http:` on a loopback host. It parses as its origin.
 */
export const runnerPairingCreateSchema = z.looseObject({
  origin: hubLink.transform((value) => new URL(value).origin).optional(),
})
export type RunnerPairingCreate = z.infer<typeof runnerPairingCreateSchema>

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
  link: hubLink.nullable(),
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
  origin: hubLink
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
 * - ready: it can serve the door, and `command` starts that.
 * - serving: it serves the door at `origin`.
 */
export const TAILSCALE_STATES = [
  "missing",
  "failed",
  "signed_out",
  "stopped",
  "no_certificates",
  "ready",
  "serving",
] as const

/** The answer of `GET /v1/door/tailscale` on the socket. */
export const doorTailscaleSchema = z.object({
  state: z.enum(TAILSCALE_STATES),
  /** The origin that it gives the door, in `ready` and `serving`. */
  origin: z.string().nullable(),
  /** What the owner runs in a terminal, in `ready`. The runner never runs it. */
  command: z.string().nullable(),
})
export type DoorTailscale = z.infer<typeof doorTailscaleSchema>

// --- Several machines of one owner --------------------------------------------
// One machine is the home: its runner serves the page of the phone. The page
// reads each other machine at the door of that machine (no server spec 5.7).

/**
 * The origin of the door of a machine, as it stands in a header of another
 * machine: in the `connect-src` of the page, and in the CORS answer. The URL
 * parser takes a host such as `*` or `a;script-src`, which such a header would
 * read as more than one origin, so only a plain name or an IPv4 address counts.
 */
export const machineOriginSchema = hubLink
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
