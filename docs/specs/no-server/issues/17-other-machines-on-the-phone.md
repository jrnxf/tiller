# Other machines as sources on the phone

Status: not started.

Wave 4. Spec: [tiller with no server](../spec.md), section 5.7.

## What

1. First prove or disprove that one push subscription takes messages from two runners with one VAPID key pair. Write the result into spec section 2.
2. The door of a second machine allows the origin of the home by name, for the requests with a bearer. It never allows credentials of a cookie across origins.
3. The phone adds a machine by its pairing link, keeps its bearer, joins its threads and automations into the lists, and removes it.
4. Each machine has its own copy and outbox, and its own mark of being off.

## Why

One list on one phone.

## Acceptance check

- Threads of two machines show in one list.
- A push from the second machine arrives.
- A separate security review read the pull request.

## Tests

- "a message for one machine went to the other"
- "any site reads my second machine"

## Dependencies

06, 08, 09, 12.
