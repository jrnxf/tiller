# The pair and devices commands of the host

Status: built in PR 564.

Wave 1. Spec: [sign-in and pairing](../spec.md), section 5.4, and rule 6.

## What

1. `tiller pair` makes a device pairing. `tiller pair --runner` makes a runner pairing. Each writes the pairing to Postgres through `platform/db/access.ts` (issue 01), with `created_by` null.
2. The command prints the link `https://<hub>/pair#<code>`, the code in groups of four, the time it ends, and a QR code of the link in the terminal. `<hub>` is `PUBLIC_ORIGIN` of the config.
3. `tiller devices list` prints the access list: id, kind, name, client, made, last use, last address, and "Expired" for an expired one. It prints no digest.
4. `tiller devices remove <id>` deletes the row and its push rows in one transaction. When the service runs, the next request of that credential gets 401.
5. The commands run on the host only. They need the database, as the store commands do. They make no HTTP call and need no credential.
6. A QR code needs a library. Before you add one, look for a maintained QR library that runs in Bun and in the browser (issue 08 draws the same code in the pairing sheet). No QR library is in `package.json` today.

## Why

No device is signed in at the first start, so the first pairing must come from the host (spec section 5.4). The same commands are the way back when the owner removed or lost each device. A person who can run them can read the database already, so they add no new power.

## Acceptance check

The security rules of the spec that this issue builds, word for word:

- "**Only the owner adds access.** A device credential makes a pairing. A runner credential cannot. The first pairing comes from the command line of the host."
- "**The hub keeps no secret it can give back.** It stores a SHA-256 digest of each credential and each pairing code. A list shows metadata only."
- "**A secret never goes in a URL that a server sees.** A credential goes in the `Authorization` header or in a cookie. The pairing code goes in the fragment of the link, which the browser does not send."

Checks:

- `tiller pair` against a test database prints a link whose code sits after `#`, and the row in `access_pairings` holds only its digest.
- `tiller devices list` prints no digest and no secret.
- `tiller devices remove` deletes the push rows of that device.
- `bun preflight` passes.

## Tests

1. "tiller pair puts the code in the path of the link"
2. "tiller devices remove leaves the push subscriptions of the device"

## Files

New: `platform/access/cli.ts`. Changed: `platform/cli.ts` (the `pair` and `devices` commands and the help text), `package.json` (the QR library, if one is added).

## Dependencies

Issue 01 (the tables and the pairing code).
