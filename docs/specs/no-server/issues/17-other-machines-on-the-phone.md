# Other machines as sources on the phone

Status: items 1, 2, 3 and 5 are built in PR 1173. Items 4 and 6 (the phone side) are built in PR 1177. Changed from the plan:

- The home and the list of machines are settings of the door that only the socket changes. The Mac app sets them over SSH together with the key, and `tiller-runner home` and `tiller-runner machine` set them on a host with no Mac app.
- A runner keeps a subscription that gets "gone" in its first 60s, because the push service of Google sends a false one (spec section 2.6).
- A push of a second machine links to the page of the home, with `?machine=<runner id>`.
- A removal tells the machine to forget its home, and the Mac app says when the machine did not confirm it.
- The page sends the key of its subscription with it, and the report of a push names the runner that sent it.
- The page asks `GET /v1/pair/versions` before the pairing, because `GET /v1/info` needs a credential.
- The page ends its own pairing with `DELETE /v1/devices/current`. No device can remove another one.
- A machine that refuses the bearer loses its copy and its outbox on the device. The runner cannot tell a removed device from one of another machine at the same address.
- The phone can start a thread with no project, and it reads the folder of such a thread and the plan limits of each machine.

Wave 4. Spec: [tiller with no server](../spec.md), section 5.7.

## What

1. First prove or disprove that one push subscription takes messages from two runners with one VAPID key pair. Write the result into spec section 2.
2. When the test passes, the machines of the owner share one key pair. The Mac app copies it to a machine that it adds, from socket to socket over its SSH connection. The private key never goes through the door or the phone. A machine with its own key sends no push to this phone, and Settings says so.
3. The door of a second machine allows the origin of the home by name, for the requests with a bearer. It never allows credentials of a cookie across origins.
4. The phone adds a machine by its pairing link, keeps its bearer, joins its threads and automations into the lists, and removes it.
5. The `connect-src` of the page allows the origin of each machine that the owner added, and no other.
6. Each machine has its own copy and outbox, and its own mark of being off.

## Why

One list on one phone.

## Acceptance check

- Threads of two machines show in one list.
- A push from the second machine arrives.
- A separate security review read the pull request.

## Tests

- "a message for one machine went to the other"
- "any site reads my second machine"
- "my second machine finished and my phone stayed quiet"
- "the door gives the private push key to a device"

## Contract for the phone side

The home is the machine whose page the phone installed. A second machine is any other one.

### What the owner does first

- The Mac app gives a machine the push key and the origin of the home, and gives the home the origin of the machine. It does this at the add and at each Reconnect, over one SSH call. The private key is only in the stdin of that call.
- It knows an origin only while that door is on. When the owner turns on a door later, or moves it, a Reconnect tells the other side.
- With no Mac app: `tiller-runner home https://<home>` on the second machine, and `tiller-runner machine add https://<machine>` on the home. This does not share the push key.
- One machine has one home. A new home replaces the old one, and ends each open connection.

### When the owner removes a machine

- Before the stop, the Mac app sends `leave` over the same SSH call. The machine forgets the origin of the home, the key pair of the home and each subscription that a page of another machine made. A machine that kept its own key keeps it.
- Only a runner that runs can forget. When the machine does not confirm it, the app says so and tells the owner how to make a new key pair.
- **Only a new key pair at the home ends the access of a host that somebody else controls.** Such a host can keep a copy of the key and of the subscription, whatever it answers. The owner deletes `push-keys.json` in the data folder of the home runner and restarts the runner. The page then finds another key at the home and subscribes again. It also finds that the other machines still have the old key, so it removes its subscription there, and a Reconnect shares the new key.
- The home then takes the origin of the machine off its list. When the home runner does not answer, the app says so and tries again: at each add, Reconnect and removal, and each time that runner answers after it did not. It takes away each row of the Mac app that has no machine, and never a row of `tiller-runner machine add`.

### What the page calls

At the home, with its cookie as today:

| Request | Answer |
|---|---|
| `GET /v1/door/machines` | `{ machines: string[] }`: the origins that the page may connect to (`machineOriginsSchema`). The page can show a machine only when its origin is here |

At a second machine, the page reads `GET /v1/pair/versions` before the pairing. It needs no credential and no version, and its answer `{ versions: { min, max } }` says nothing else of the machine. After the pairing, and after each start, the page reads `GET /v1/info`, which has the same `versions` and the runner id. When the version of the page is not between them, the page does not pair and reads no list. It names the side to update. `POST /v1/pair/redeem` and the paths of `/v1/push`, `/v1/devices` and `/v1/door/machines` do not check the version, so a pairing can work with a machine whose lists then all fail.

Each path of the door as at the home (`DOOR_PATHS` in `runner/server/door-paths.ts`), with `Authorization: Bearer <credential>`, `Protocol-Version` and `credentials: "omit"`:

- **Pairing.** `POST /v1/pair/redeem` with `{ code, kind: "device", client: "browser", name }`. The answer is `{ id, kind: "device", credential }` and no cookie. The page sends no old bearer with it: another runner can have the address now. So a machine that the device pairs with again can show the device two times, until the owner removes the old one there.
- **Removal.** `DELETE /v1/devices/current` with `content-type: application/json` and no body removes the device that asks, ends its streams and drops its push subscription. The answer is 204.
- **The runner id.** Before a write, the page asks `GET /v1/info` when the last answer is not fresh. Another id: the page sends that address nothing more.
- **Request headers** that the page may send: `authorization`, `content-type`, `last-event-id`, `Idempotency-Key`, `Protocol-Version` and the commands header (`HOME_HEADERS` in `runner/server/door.ts`). Another header that a browser does not always allow fails the preflight.
- **Answer headers** that the page can read, beside the ones that a browser always shows: `Automations-Version` and `Retry-After`.
- **Streams** need `fetch`, as `EventSource` sends no bearer.
- **Attachments.** An `<img>` sends no bearer. The page fetches the file and shows a `blob:` URL, which the policy allows.

### Errors

| What the page sees | What it means |
|---|---|
| A `TypeError` of `fetch` | The machine is off, or does not name this home, or is not in the list of the home. The browser hides which one, so the text for the owner must name the first two. The page checks the third with `GET /v1/door/machines` |
| 401 `signin_required` | The bearer ended, or the owner removed the device there. Pair again |
| Any other 401 | It is not from the machine: a proxy at that address gave it. The machine is away. The bearer, the saved copy and the waiting messages stay |
| No answer on an open connection | The new thread page waits 1s, then goes on with the kept list, and the message waits. It stays on that machine. With no kept list, it says so, and the owner picks another machine |
| 400 `pairing_invalid`, 429 `pairing_limit` or `redeem_limit` | As at the home |
| 400 `version_app` | The machine speaks only newer versions. Update the page: the home serves it, so update the home, then load the page again. A request with no `Protocol-Version` counts as version 1 and gets this answer too |
| 400 `version_server` | The machine speaks only older versions. Update the runner of that machine |
| 400 `version_header` | `Protocol-Version` is not a whole number above 0. A bug of the page |
| 409 `key_changed` | Only of `PUT /v1/push`. The machine has another push key now, and stored nothing. See Push |
| 403 `origin_refused` | The page never reads it, because a refused origin gets no CORS header |

### Push

- The phone has one subscription, made with the key of the home. It sends the same one to each machine: `PUT /v1/push` with `{ publicKey, endpoint, keys }`, and again when the endpoint changes. `publicKey` is the key that made the subscription, so the one of the home.
- Before that, it compares the `publicKey` of `GET /v1/push` at both. Equal: the machine shares the key, and its pushes arrive. Different: they do not. The page then sends no subscription there, removes one that it has there (`DELETE /v1/push`), and says so. A live subscription makes the machine keep its own key, so without the removal a Reconnect could not share it.
- A 409 `key_changed` means that the key of that machine changed after the page read it. At the home, the page reads the key again and subscribes with it (`web/src/api/device-push.ts` does this). At a second machine, it compares the two keys again and does not subscribe anew: a new subscription would end the pushes of the other machines.
- A tap opens `<home>/threads/<thread>?machine=<runner id>`. The runner id is the `id` of `GET /v1/info` of that machine. A link with no `machine` is a thread of the home.
- The `data` of a notification is `{ id, runner }`, and the service worker sends it to `POST /v1/push/report` of the home. The home writes the time only for a push of its own, and answers 204 for one of another machine. So the "last push" of the second machine does not move.

### A machine at a new address

The owner pairs the machine again with a link of its new address. When the runner id is the same and the old address does not answer as that machine, the record takes the new address, and the messages that wait move with it in one write. The record names the old address until the write is done, so a page that ends in the middle goes on at the next load. The saved copy does not move: the page reads it again. When the runner id differs, what waited at that address goes.

The old device stays in the device list of that machine, and the owner can remove it there. The page does not end it: the runner id is only a claim, so another machine at the new address could take the old bearer and use it at the real one. A bearer goes only to the address that gave it.

### The page and its policy

The `connect-src` is in the header of `index.html`, from the moment of the load. After the owner adds a machine, an open page and the saved page of the service worker still have the old policy. The browser tells the page of a blocked request with a `securitypolicyviolation` event. The page then reads `GET /v1/door/machines`. When the origin is there, the service worker saves the page again, and the page loads one time. It does this at most once in 10m for an origin, so there is no loop. The pairing link waits in `sessionStorage` over that load.

### Why this way

- The list is changed only on the socket. A path of the door would let a stolen device credential, or a script in the page, open the page to a site of its own. Each change is a line in the log. The other design, a door path that tells each other device, lost: the notice comes after the harm.
- The second machine learns its home before any pairing, because a preflight request has no body and no credential. Learning it from the pairing lost.
- A cookie of a second machine counts for nothing in a request of the home page. Two machines of one network are one site, so the browser can send it.
- A machine whose own key has a live subscription keeps its key. A replacement would end the pushes of a phone that works.
- The Mac app saves the card of a machine before it shares the key, so a quit in the middle leaves no machine that nobody knows. With a list of machines that it cannot read, it changes nothing. A second try of one failed row lost, because a quit forgets that row.
- The Mac app takes the origin of a machine from the answer of that machine. A host that the owner added can so name an origin for the page of the home. It gets no more than the owner gives it: a page that may connect there, and no credential.

### Not tested

An iPhone, Safari, Apple's push service, and a real SSH server (the checks ran the commands through a local shell in its place).

## Dependencies

05, 06, 08, 09, 12, 13.
