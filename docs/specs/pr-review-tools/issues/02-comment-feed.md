# New review comments in auto-fix

Status: held. The owner held it on 2026-12-26 (spec section 7.3).

Wave 2. Spec: [review comments in the pull request tools](../spec.md), section 5.7.

## What

1. The read of the watch gets the times and the authors of the newest comments of each linked open pull request: review threads, reviews and the conversation. It gets no body.
2. `pull_requests` gets `comments_seen` and `comment_notices`, with Drizzle and a migration, at the next free schema version. A link sets `comments_seen` to the time of the link.
3. The watch sends a comment notice when auto-fix is on and a comment is new, by a trusted author or a bot, and not by the sign-in of this Mac. It waits until the newest new comment is 60s old. The text and the command id are in spec 5.7.
4. At most 5 comment notices in a row for one pull request (`COMMENT_NOTICES`). A message of the owner in the thread, or auto-fix on from off, sets the count to 0.
5. The labels of the two auto-fix switches become "Fix failed checks and review comments" (`web/src/components/thread/thread-panel.tsx`, `web/src/components/mac-settings.tsx`). The description of `pr.watch` names the comments too.
6. Measure the point cost of the larger read with `rateLimit { cost }`, and write it into spec section 2.2.

## Why

With auto-fix on, the owner wants a review handled while away, as a failed check is. The notice holds no text of a comment, so the text reaches the agent only through `pr.comments`, with its marks. The replies still wait on the owner's card.

## Acceptance check

- With the fake `gh` and a test clock: a new comment of a collaborator on a pull request with auto-fix on starts one turn. A second read of the same comment starts none.
- A reply that the agent posted starts no turn.
- A comment that was there at the link starts no turn.
- `bun preflight` passes.

## Tests

Each one is a test of `runner/watch/watch.test.ts`.

1. "a reply of the agent starts the next fix turn, with no end"
2. "a comment of a stranger on a public repository starts a turn"
3. "one review with 5 comments starts 5 turns"
4. "the comments that were there at the link start a turn"
5. "the text of a comment is in the notice of the watch"
6. "a sixth comment notice in a row starts a turn while the owner is away"

## Files

Changed: `runner/watch/watch.ts`, `runner/watch/watch.test.ts`, `runner/github/client.ts` (the read query), `runner/github/fake-gh.ts`, `runner/store/schema.ts`, `runner/store/migrate.ts`, `runner/store/store.ts`, `runner/tools/pr.ts` (the `pr.watch` description), `web/src/components/thread/thread-panel.tsx`, `web/src/components/mac-settings.tsx`.

The automations build changes `runner/watch/watch.test.ts` (one line) and `thread-panel.tsx` (3 lines). Start after it is on main.

## Dependencies

Issue 01 (`pr.comments` and `pr.reply`). The owner's pick.
