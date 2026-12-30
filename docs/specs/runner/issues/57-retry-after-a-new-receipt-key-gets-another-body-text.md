# After a new receipt key, a retry gets "sent before with another body"

Status: done in PR 948. Each digest now starts with a short id of the key (an HMAC of a fixed text), so no store change was needed. Measured before the fix: the new test got "This command id was sent before with another body." after the key file was removed.

Spec: [the runner](../spec.md), section 5.2, the store.

## What happens

The runner keeps a receipt for each agent add or remove, with a digest of the command made with the receipt key (`runner/providers/acp.ts:364-366`). A retry with the same id compares its digest with the kept one. When they differ, the retry is refused with "This command id was sent before with another body." (`acp.ts:367-374`).

When the key file is lost, the runner makes a new key at its next start. Then a retry of an earlier add or remove, with the same id and the same body, gets a new digest. So it gets the "another body" text, which is false. The command does not run twice.

PR 864 added a warning to the key refusal steps: after a new key, the runner refuses such a retry (`runner/store/receipt-key.ts:27-31`). It did not add a new text for the retry itself.

## Why

The owner, or a client, reads that the body changed when it did not. The text points at the wrong cause.

## What to do

Give the retry its own text when the kept digest does not match the key now. One way: keep a short id of the key with each receipt. When the id differs, refuse with a text that says the receipt key changed since the first send.

## Acceptance check

- After a new key, a retry of an earlier add or remove with the same body gets a text that names the key change.
- A retry with a changed body still gets "This command id was sent before with another body."
- The command still does not run twice.
- `bun preflight` passes.

## Tests

One runner test, bug name "a retry after a new receipt key says the body changed".

## Dependencies

None.

<!--
Sources of each fact:
- The digest compare and the refusal text: read, runner/providers/acp.ts:364-374 on origin/main 78884c641.
- The warning in the key refusal: read, runner/store/receipt-key.ts:27-31 on origin/main 78884c641.
- A retry after a new key gets id_reused and does not run twice: measured in PR 864, from its review. Not measured here.
-->
