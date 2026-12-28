# The service as a sender

Status: built in PR 1045. Changed from the plan:

- The function is `storeFromService` of `platform/hub/mailbox.ts`. It checks the schema and the size first, because a runner closes its line on a bad command, and the hub sends that command again on each new line.
- The same command again, as after a restart of the service, is held once.
- A command that the owner takes back stays as refused with `mailbox_taken_back`, until the service removes it. Without that, the service cannot tell it from a command that the runner took.
- A refused command of the service sends no push that says "Your message was refused".
- The thread view names the automation too: in the turn, on a message that waits at the hub, and in the queue. The queue now names each sender that is not the owner.

Wave 2. Spec: [automations](../spec.md), section 5.4.

## What

1. A new kind of `from` in `chat/protocol/schema.ts`: `{ kind: "automation", automation, name, run }`. An older reader keeps it as an unknown kind (protocol rule 7). Update the protocol spec in the same pull request.
2. The mailbox takes a command from the service with no device. Add one function for it beside the store of today, with the same order and cap rules.
3. The runner writes the `from` of the command on the first message, as it does for a thread or the watch.
4. A message of an automation starts with one line that names it: `[From the automation "<name>", not the owner]`, in the shape of the heading of a thread message (`runner/queue/queue.ts`).

## Why

No service code sends a command today, and no sender kind names the service. Each run and each reminder line needs both.

## Acceptance check

- The bug tests below pass.
- The protocol proof test still passes, with the new kind in the schema proof.

## Tests

1. "a message of an automation reads as a message of the owner"
2. "an older hub drops the sender of an automation message"
3. "a run that the service sends again after a restart starts twice"
4. "a run that the owner took back still runs"
5. "a bad command of an automation keeps the Mac off the hub"
6. "a refused run says that the Mac refused the owner's message"
7. "a waiting message of an automation shows as a message of the owner"

## Dependencies

None.
