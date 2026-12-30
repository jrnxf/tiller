# The proof on each request

Status: built in PR 572.

Wave 2. Spec: [sign-in and pairing](../spec.md), sections 5.1, 5.9 and 5.13, rules 1 to 7, and "done when" items 1, 6 and 9. The owner's pick: section 6.1.4.

## What

1. `checkRequest` in `platform/http/guards.ts` gets the order of spec section 5.9:
   1. The peer rule of today, unchanged (`TRUSTED_PEERS`).
   2. The `Host` check, unchanged.
   3. The proof: a public path, a token of today on a route that takes it, a device credential, or a runner credential on the line path. Else 401 with `signin_required`. A credential of the wrong kind gets 403 with `credential_kind`.
   4. The `Origin` check on a request that changes state and carries a cookie. A request with a bearer skips it.
   5. The size cap and the JSON check, unchanged.
2. The proof reads the cookie `__Host-tiller_session` or `Authorization: Bearer agd_…` or `agr_…`, and checks it with the code of issue 01. It runs on each peer, loopback too.
3. A route mark for the public paths, in `platform/http/router.ts`. The public paths, and no others: the files of the web build and the sign-in page, `GET /v1/info`, `POST /v1/pair/redeem`, the webhook routes (`exemptOrigin` today), and the health check of the host if one exists.
4. A route mark for the paths that a runner credential reaches. Today that is `DELETE /v1/runners/current` and the line path. The hub copy spec adds its two file paths (hub copy issue 10) through this mark.
5. `GET /v1/info` on the hub: the kind `hub`, its id, its name and its versions. The hub id is the UUID of the `hub_identity` table of issue 01.
6. `platform/http/page-reads.ts` names the preloads only when the page request carries a valid cookie. A page with no cookie starts no read that fails.
7. The handler gets the credential id of the request, so later issues know the device of each request (issue 07, and the mailbox of the hub copy spec).

## Why

The owner picked a sign-in on each route of the hub, the console of today too (spec section 6.1.4). Once the hub has a mailbox, a person who can send a command to it can run code on a paired Mac. The network gate alone is no longer enough (spec section 1).

## Acceptance check

The security rules of spec section 4, word for word:

1. "**Each request proves who sent it.** The hub answers no request without a credential, a token of today on its own routes, or a public path. The peer address never replaces a credential."
2. "**One credential for each device and each runner.** Two devices never share one. So the owner removes one device and the others keep working."
3. "**The hub keeps no secret it can give back.** It stores a SHA-256 digest of each credential and each pairing code. A list shows metadata only."
4. "**A secret never goes in a URL that a server sees.** A credential goes in the `Authorization` header or in a cookie. The pairing code goes in the fragment of the link, which the browser does not send."
5. "**A runner credential holds the line of its own runner, and nothing else.** It reads no thread, sends no command and makes no pairing."
6. "**Only the owner adds access.** A device credential makes a pairing. A runner credential cannot. The first pairing comes from the command line of the host."
7. "**The network gate stays.** Sign-in is a second wall inside it, not a reason to open the hub to the internet."

The scope of every route, spec section 6.1.4, word for word: "Each route of the hub, the console of today too. The network gate stays outside." And spec section 5.9: "The hub checks the proof on each peer, loopback too."

Checks:

- A test walks the route table of the service. Each route but the public paths answers 401 `signin_required` to a request with no credential, from loopback. A new route with no mark fails this test. ("Done when" item 1.)
- A runner credential gets 403 `credential_kind` on `GET /v1/threads` and on each `/api/` route. ("Done when" item 6.)
- `RUNS_API_TOKEN` and `TICKETS_API_TOKEN` still work on their marked routes only.
- A cold page load with a valid cookie preloads its reads. A cold page load with no cookie names none.
- `bun preflight` passes.

## Tests

1. "a route with no public mark answers a request with no credential" (the walk of the route table)
2. "a request from loopback needs no credential"
3. "a runner credential reads the thread list"
4. "a cookie request from another origin changes state"
5. "a page with no cookie starts preloads that fail"

## Files

Changed: `platform/http/guards.ts`, `platform/http/router.ts` (the two marks), `platform/http/server.ts`, `platform/http/page-reads.ts`, each route file in `platform/http/routes/` that holds a public path. New: a `/v1/info` route in `platform/http/routes/`. Changed: the read of the hub id in `platform/db/access.ts` (issue 01).

## Dependencies

Issue 01 (the check of a credential). Issue 03 (the error codes). Issue 06 must land first or in the same release: after this issue, the command line of the host needs the runs token on loopback. The release notes say that the owner runs `tiller pair` on the host right after the deploy.
