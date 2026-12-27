# Push from the runner

Status: not started.

Wave 2. Spec: [tiller with no server](../spec.md), section 5.6.

## What

1. Move the rules of `platform/notify/thread-push.ts` that decide when a thread needs the owner, its texts and the sender of `web-push.ts` to `shared/notify/`. The hub uses them from there.
2. The runner makes a VAPID key pair on the first use, in its data folder with mode 0600, and stores the subscriptions and the claims in its store.
3. The paths at the door: the public key, subscribe, unsubscribe, and the report of a push. A device reaches only its own subscription.
4. The service worker shows an alert for each push and reports it. Settings shows "last push received" for each device, and the runner logs each report with no text of the thread.

## Why

The phone learns that a thread needs the owner, with no server and no relay.

## Acceptance check

- An ask sends one push. A second check or a restart sends no second one.
- A "gone" answer removes the subscription.
- A push arrives in a real desktop browser, and its report is in the log.

## Tests

- "I get two alerts for one question after the runner restarts"
- "the runner keeps sending to a phone that removed the app"
- "one device reads or removes the subscription of another"

## Dependencies

03, 04, 05, 10.
