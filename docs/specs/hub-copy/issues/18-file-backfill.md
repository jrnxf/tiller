# Send the files of threads that the hub copied before the file sender

Status: built in PR 993. The first way: the `files` frame after `welcome`.

Spec: [the hub copy and the mailbox](../spec.md), section 5.10, and the owner's pick 6.1.5. Issue 17 sends a file only after the `ack` of the batch that names it.

## What

1. The runner learns which files of a copied thread the hub lacks, and sends them with the sender of issue 17.
2. The spec picks how the runner learns it. Two ways to weigh:
   - The hub lists the ids that the entries of a live copy name and that `hub-files` lacks, after `welcome`, in a frame of its own.
   - The runner queues each file that the entries up to the `seq` of a `want` name. The hub answers 200 with no write for a file that it holds, but the bytes still cross the network at each connect.
3. A file that the store of the Mac no longer holds stays "On the Mac. Not copied yet." on the phone, as today.

## Why

The sender of issue 17 hears only an `ack`. A thread that the hub copied before that change gets no `ack` for its old entries: on each new line the hub sends `want` from the `seq` that it holds, so the runner never sends those entries again. The phone shows "On the Mac. Not copied yet." for each image of those threads, for good.

Two more cases leave the same gap:

- The line drops after the hub took a batch and before its `ack` reached the runner. The `want` of the next line starts after that batch.
- The runner pairs again with the same hub after a refusal (`signin_required`). The refused `hub.json` keeps the hub id and name, but the answer of `state()` (`RunnerHub`) drops the id, so issue 17 lets go of the files of before. The cheap fix: a pairing method that returns the hub of `hub.json` for a paired and for a refused file, and the line compares that id with the new one.

## Acceptance check

- An image in a thread that the hub copied before issue 17 reaches the hub after the next line opens, and the phone shows it while the Mac sleeps.
- A file that the hub holds does not cross the network again at each connect.
- `bun preflight` passes.

## Tests

1. "an image of a thread that the hub copied before the file sender reaches the hub"

## Files

Changed: `runner/hub/line.ts`, `runner/hub/line.test.ts`. With the first way: `chat/protocol/line.ts` (the new frame), `platform/hub/line.ts`, `docs/specs/hub-copy/spec.md` (section 5.10).

## Dependencies

Issue 17.

## Known gaps

- The re-pair after `signin_required` has no test of its own. The `files` frame of the next `welcome` lists the same files again, so a regression there costs one more round, not a lost file.
- The hub lists a file at each connect while `hub_files` lacks it: one that the store of the Mac lost, or one that the hub or a proxy refused. The runner skips a lost file until its next run. It tries a refused file once more at each connect, so a hub or proxy that keeps refusing it costs one put per connect.

