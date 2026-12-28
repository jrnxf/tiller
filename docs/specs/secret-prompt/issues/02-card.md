# The secret card

Status: dropped, never built. The owner dropped the tool on 2026-12-27, so that no path collects secrets where an agent could go rogue. The agent gives the owner exact steps instead (the status of [the spec](../spec.md)).

Wave 2. Spec: [a secret prompt for an agent](../spec.md), section 5.8.

## What

1. A real mock of the card in the styles of the app, with real content (a GitHub token, and a card with a user name and a password). The owner picks it before the build of the card starts.
2. The view model in `chat/client/secret-card.ts`: the open card from the events (`chat/client/open-card.ts` gets the kind `secret`), the check of the inputs (a required field, the 4,096 byte limit), and the line of a closed card.
3. The seal in `chat/client/secret-seal.ts`: the values, the padding and the HPKE seal to the key of the event, with the associated data of spec 5.4. The same package as the runner.
4. The card in `web/src/components/thread/secret-card.tsx`, in the cards slot of `thread-cards.tsx`: Base UI `Field` and `Toggle`, and the `input`, `button` and `spinner` parts of the app. No Radix part. No "Loading" text: the sent state is the spinner in the button.
5. The stable id `secret-card` in `web/src/lib/keys.ts`.
6. "Needs you": the label "Needs a secret" for a thread with an open card (`chat/client/owner-label.ts`, `chat/protocol/needs-you.ts`).
7. The line of a closed card in the turn (`chat/client/thread-turns.ts`, `web/src/components/thread/thread-turn.tsx`).
8. The values stay in the state of the component. Check each place that keeps what the owner typed or sent (the draft store, `sent-commands.ts`, an error report) and keep the card out of it.
9. A fixture of the fake source with an open card and a closed one, so the card shows with no runner.

## Why

The card is the one place where the owner sees what is asked and why, and the one place where the value is in the clear in the app.

## Acceptance check

- In the desktop app with the fake driver: the card shows, a value goes in, "Send" closes it, and the test command of issue 01 reads the value.
- The card with 8 fields fits a small window and scrolls inside it. A card with 1 field is as tall as its content.
- Look at the card in the light theme and in one dark theme, at the desktop width and at the phone width. Fix what looks off.
- A reload of the window while a value is typed leaves the input empty.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. "a value that the owner typed into the card is in the stored draft after a reload" (a unit test of the view model and the draft store)
2. "the app sends a required field empty, and the agent gets a file with nothing in it" (a unit test of the view model)
3. "the app seals an answer that the runner cannot open" (one test that seals with the client code and opens with `runner/secrets/seal.ts`)
4. "a closed card shows the value or the label of a field in the sidebar or in the push line" (a unit test of `owner-label.ts`)

Browser test: "the owner gives a secret in the card, and the agent's command gets it". The score is 70: it is a control of a run that a lower level cannot prove end to end, because the seal runs in the page. It replaces no unit test. If the test of item 3 and the integration tests of issue 01 make it a repeat at the review, drop it.

## Files

New: `chat/client/secret-card.ts`, `chat/client/secret-seal.ts`, their tests, `web/src/components/thread/secret-card.tsx`, a fixture in `web/src/api/fake-source/fixtures/`.

Changed: `chat/client/open-card.ts`, `chat/client/owner-label.ts`, `chat/client/thread-turns.ts`, `chat/client/index.ts`, `chat/protocol/needs-you.ts`, `web/src/components/thread/thread-cards.tsx`, `web/src/components/thread/thread-turn.tsx`, `web/src/lib/keys.ts`.

The automations build changes `thread-turn.tsx`, `thread-turns.ts` and `owner-label.ts` too (spec 5.11). Start after it is on main.

## Dependencies

Issue 01. The owner's pick of the mock.
