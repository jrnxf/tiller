# Credentials and pairing in the runner

Status: built in PR 1155. Changed from the plan:

- A removal deletes the row of the device, as the spec says ("Remove" deletes the credential), so the table has no "removed at". No part reads a removed row.
- A device row holds its client too (browser, Mac app, phone app), so `GET /v1/devices` answers in the form that the devices screen of the hub reads today.
- `POST /v1/pairings` on the socket takes an optional `origin` and answers the link for it. With none, the link is null. The door task gives the origin of the settings.
- A credential with no use for 30 days stops working, as in the sign-in spec 5.2.

Wave 1. Spec: [tiller with no server](../spec.md), section 5.2.

## What

1. Move the pure code of `platform/access/credential.ts` and `platform/access/pairing.ts` (the code, its text form, the digest, the lifetimes, the failure limit) to `shared/access/`. The hub imports it from there.
2. Add a step to the runner store with two tables: the pairings (digest, expiry, used at) and the devices (id, name, credential digest, made at, last used at, removed at). Write the queries with Drizzle in `runner/store/`.
3. Add a `runner/access/` module with a small interface: make a pairing, redeem it for a credential, check a credential, list the devices, remove a device, and a signal when a device goes, for the open streams.
4. Add the socket paths that make a pairing, list the devices and remove one. Add `tiller-runner pair`, which prints the code and the link.

## Why

The door needs a sign-in, and the store of the runner is its one home.

## Acceptance check

- A pairing works once, and ends after its lifetime.
- A removed credential is refused by the next check.
- No log line and no store row holds a code or a credential in clear.

## Tests

- "a pairing link that I used on my phone lets a second person in"
- "a phone that I removed still reads my threads"
- "a restart of the runner signs my phone out"

## Dependencies

None. It is the same work for each kind of front, so it runs beside the gate. The setup of `shared/` comes from 10, which merges first.
