// The pair and devices commands of the host (sign-in spec 5.4). No device is
// signed in at the first start, so the first pairing comes from here. The
// same commands are the way back when the owner removed or lost each device.
//
//   tiller pair [--runner]
//   tiller devices list
//   tiller devices remove <id>
//
// They read and write Postgres directly, as the store commands do, with no
// HTTP call and no credential: a person who can run them can read the
// database already. The pairing code goes to the terminal of the owner one
// time, in the answer of the command, and nowhere else: no log, no file.
//
// platform/cli.ts runs them.

import { renderUnicodeCompact } from "uqr"

import { formatPairingCode } from "../../shared/access/pairing"
import { listCredentials, removeCredential } from "../db/access"
import { isIdle } from "./credential"
import { createPairing } from "./pairing"

import type { AccessListRow } from "../db/access"
import type { Db } from "../db/pool"

export const pairUsage = "Usage: tiller pair [--runner]"

export const devicesUsage = `Usage:
  tiller devices list
  tiller devices remove <id>`

/** The outcome of one command: the text to print and the exit code. */
export type AccessCommandResult = { output: string; code: 0 | 1 }

type Deps = { db: Db; now?: () => Date }

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Text that a device chose, such as its name, made safe for a terminal. A
 * control character, a line or paragraph separator, or a format character (an
 * escape sequence, a carriage return, a right-to-left override) could move
 * the cursor, recolor the screen or forge another row, so each one prints as
 * U+FFFD. The zero-width joiner (U+200D) stays: it moves nothing, and an
 * emoji such as a family needs it.
 */
function printable(text: string): string {
  return text.replace(/[\p{Cc}\p{Zl}\p{Zp}]|(?!\u200D)\p{Cf}/gu, "\uFFFD")
}

/** A time for the terminal, in UTC to the minute: `2026-12-22 17:40 UTC`. */
function timeOf(date: Date): string {
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`
}

/**
 * `tiller pair`: makes a pairing. For a device, it prints a link, the code
 * and a QR code of the link. The code sits in the fragment of the link, which
 * a browser does not send to the server. For a runner, it prints the hub URL
 * and the code, which the runner takes (spec 5.7 and 5.8). A runner has no
 * use for the link, and a phone that scans a runner QR code would spend a
 * failed redeem.
 */
export async function runPairCommand(
  args: readonly string[],
  deps: Deps & { origin: string },
): Promise<AccessCommandResult> {
  const runner = args.length === 1 && args[0] === "--runner"
  if (args.length > 0 && !runner) return { output: pairUsage, code: 1 }
  const kind = runner ? "runner" : "device"
  const now = deps.now?.() ?? new Date()
  const pairing = await createPairing(deps.db, {
    kind,
    createdBy: null,
    now,
  })
  const head = `A pairing for a ${kind}. It works one time and ends at ${timeOf(pairing.expiresAt)}.`
  const code = `  Code: ${formatPairingCode(pairing.code)}`
  if (runner) {
    const output = [
      head,
      "Give the hub URL and the code to the runner. A Mac app pairs its own runner, so it needs no runner pairing.",
      "",
      `  Hub: ${new URL(deps.origin).origin}`,
      code,
    ].join("\n")
    return { output, code: 0 }
  }
  const link = new URL("/pair", deps.origin)
  link.hash = pairing.code
  const output = [
    head,
    "Open the link on the new device, or type the code where it asks for one.",
    "",
    `  ${link.href}`,
    "",
    code,
    "",
    renderUnicodeCompact(link.href, { border: 2 }),
  ].join("\n")
  return { output, code: 0 }
}

const listHeader = [
  "id",
  "kind",
  "name",
  "client",
  "made",
  "last use",
  "address",
  "state",
]

/** One row of the access list. It holds metadata only, never a digest. */
function rowCells(row: AccessListRow, now: Date): string[] {
  return [
    row.id,
    row.kind,
    printable(row.name),
    printable(row.client),
    timeOf(row.createdAt),
    row.lastUsedAt === null ? "never" : timeOf(row.lastUsedAt),
    row.lastAddress === null ? "-" : printable(row.lastAddress),
    isIdle(row, now) ? "expired" : "active",
  ]
}

/**
 * Rows as columns padded to their widest cell, as `docker ps` prints. Widths
 * count terminal columns, so a wide character or a combining mark keeps the
 * columns in line.
 */
function table(rows: readonly string[][]): string {
  const widths = listHeader.map((_, column) =>
    Math.max(...rows.map((cells) => Bun.stringWidth(cells[column] ?? ""))),
  )
  return rows
    .map((cells) =>
      cells
        .map((cell, column) =>
          column === cells.length - 1
            ? cell
            : cell +
              " ".repeat(
                Math.max(0, (widths[column] ?? 0) - Bun.stringWidth(cell)),
              ),
        )
        .join("  "),
    )
    .join("\n")
}

/** `tiller devices list` and `tiller devices remove <id>`. */
export async function runDevicesCommand(
  args: readonly string[],
  deps: Deps,
): Promise<AccessCommandResult> {
  const [command, id, ...rest] = args
  if (command === "list" && id === undefined) {
    const rows = await listCredentials(deps.db)
    if (rows.length === 0) {
      return {
        output: "No paired devices or runners. Make a pairing: tiller pair",
        code: 0,
      }
    }
    const now = deps.now?.() ?? new Date()
    const cells = rows.map((row) => rowCells(row, now))
    return { output: table([listHeader, ...cells]), code: 0 }
  }
  if (command === "remove" && id !== undefined && rest.length === 0) {
    if (!uuidPattern.test(id)) {
      return { output: `Not the id of a device or a runner: ${id}`, code: 1 }
    }
    const removed = await removeCredential(deps.db, id)
    if (removed === null) {
      return { output: `No device or runner has the id ${id}.`, code: 1 }
    }
    const output = [
      `Removed the ${removed.kind} ${printable(removed.name)} (${id}).`,
      `The running service closes the open connections of this ${removed.kind}.`,
    ].join("\n")
    return { output, code: 0 }
  }
  return { output: devicesUsage, code: 1 }
}
