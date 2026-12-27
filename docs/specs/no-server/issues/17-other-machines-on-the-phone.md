# Other machines as sources on the phone

Status: not started.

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

## Dependencies

05, 06, 08, 09, 12, 13.
