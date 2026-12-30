# A key file deleted during the read gets the size text

Status: done in PR 948: the `nlink` check now runs before the size check. No test, as the issue says.

Spec: [the runner](../spec.md), section 5.2, the store.

## What happens

`readKey` (`runner/store/receipt-key.ts:105`), which `receiptKey` calls, opens the key file and checks it in this order (`runner/store/receipt-key.ts:124-140`):

1. It is a file (`:126`).
2. Its size is 32 bytes (`:131`).
3. It still has a name: `nlink` is not 0 (`:137`).

When the file is deleted after the open, and its size is also wrong, the size check runs first. The owner gets "has N bytes, not 32", not the text that says the key changed while it was read (`receipt-key.ts:106`).

## Why

The text sends the owner to a backup for a size problem. The real cause is another process that removed the file.

## What to do

Move the `nlink === 0` check before the size check.

## Acceptance check

- A key file that is removed after the open gets the "changed while it was read" text, whatever its size.
- `bun preflight` passes.

## Tests

No new test. The case needs a delete in the short time between the open and the `fstat`, and the fix is a swap of two checks.

## Dependencies

None.

<!--
Sources of each fact:
- The order of the checks: read, runner/store/receipt-key.ts:124-140 on origin/main 78884c641.
- The changed text: read, runner/store/receipt-key.ts:106 on origin/main 78884c641.
-->
