# Show the messages of a child thread as a chat

Status: built on the branch `thread-update-mocks`.

Spec: [tools for threads](../spec.md), sections 5.6 and 5.8.

## What

1. The notices of a child, and the messages that the parent sends to it, show as one card in the parent thread. At rest the card is one row with the last message. A click opens the chat in place.
2. Turns that only answer a notice join in one group. Work of the parent, or a message of the owner, starts a new card at its own place.
3. Each child in a group has its own card.
4. The last answer of the parent shows under the cards. The earlier ones are in a fold.
5. A message from a parent, or from another thread, keeps its notice row.

## Why

Each notice showed its full text with a small "From" line, and the answer of the parent came right after it. Some notices in a row read as one wall of text, and it was hard to see who said what.

## Acceptance check

- Two notices of one child with only text between them show one card with two messages.
- A tool call or a message of the owner between two notices gives two cards.
- A new notice that joins the group keeps an open chat open.
- A failed `thread.send` does not show in the chat.
- `bun preflight` passes.
