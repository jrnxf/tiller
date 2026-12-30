# Push from the runner

Status: built in PR 1167. Changed from the plan:

- The id of a push is in the `data` of its notification, not beside it. Safari reads the message by itself and gives the service worker the notification alone, so an id beside it would never come back.
- An open thread holds its push back for 3s, and then the seen mark decides. The rule of the hub (an open thread gets no push) would let a window that stays open on a desk mute the phone.
- "Push when a thread ends" is a switch of each device, not one for all.
- A new device tells each other device "A new device paired: <name>" (sign-in spec 5.2).
- The page renews a subscription that the runner lost, with no question to the owner. The switch for a thread that ends is then off again.
- A device whose sign-in expired gets no push, and nobody gets one while the door is off. The fact counts as told, so an old alert does not come later.
- A push that waits for its next try is in the store, so a restart keeps it. One that a stop cuts off in the middle of its send is not sent again, because it can have come.
- A reminder comes again each minute for 24h after it fired, until each device has it. After that the history says whether a device got it. The 24h do not start at the due time, because a reminder of a computer that was off for days still comes once.
- A run that was refused pushes, also when its thread failed before. Only a failed turn leaves the push to its thread.
- An approval says "Wants to run <tool name>", as its card does.
- The runner sends only to a public https host. It checks the address of each connection, and it has no list of vendors.
- The Mac app gets no push. Its Notifications screen shows the way to the list of phones.
- A real push went from a test runner through the push service of Google to a desktop Chromium. No push to an iPhone or to Safari was tested, because it needs a real Apple device. No push to a real Firefox was tested either.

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
