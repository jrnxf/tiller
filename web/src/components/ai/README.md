# AI Elements on Base UI

These parts come from AI Elements (registry.ai-sdk.dev). They are ported by
hand to the Base UI primitives of `components/ui`. Never add a Radix part.

- `asChild` became `render`. The Radix `data-[state=open]` became the Base UI
  attributes: `data-panel-open` on a trigger, and `data-open` with the
  `data-starting-style` and `data-ending-style` pair on a panel.
- `Conversation` sits on the Message Scroller of the app, not on
  use-stick-to-bottom. The run view holds the scroller provider, so the
  pinned bar can scroll to a message.
- `Shimmer` draws the sweep of the shadcn `shimmer` utility, but moves only
  by `transform`, so it runs on the compositor (its CSS is in `index.css`).
  It stops for reduced motion.
- `MessageResponse` renders the text of the model as Markdown (GFM) with
  streamdown. It loads nothing from the text and
  renders no raw HTML. The streaming caret sits at the end of the last text.
- The types of the `ai` package are local, so no package was added.
- `ChainOfThought` is the work of one reply: a line that opens to a timeline.
  A `Tool` is one quiet line in a step of it, not a card.
- These files are the source of the `chat-elements` registry item
  (`registry.json`, decision 0005). Import only what a host has.
