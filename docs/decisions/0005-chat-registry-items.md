# 0005: The chat parts ship as shadcn registry items from their place in the web app

Status: proposed on 2026-12-08. A throwaway base-vega Vite app installed the three items, and its type check and build passed on 2026-12-08.

## Question

A second host app shows a chat session with the same transcript and composer as the run page of tiller. Each app has its own `components/ui` and its own shadcn style (tiller is base-nova). How does the second app get the parts, with no copy that someone keeps by hand?

## Decision

The parts are three shadcn registry items in `registry.json` at the root. The source of each item is the file that the tiller web app imports, at the path where a host installs it.

| Item | Files | What it holds |
| --- | --- | --- |
| `chat-elements` | `web/src/components/ai/*`, two hooks | The AI Elements, with the theme tokens and utilities of the chat in `cssVars` and `css` |
| `chat-transcript` | `web/src/components/chat/*`, apart from the composer | Turns, steps, tool calls, messages, code, diff and terminal blocks, markers and the approval card |
| `chat-composer` | `web/src/components/chat/composer*.tsx` | The text box, the attachments slot, the send and cancel buttons, and the queue |

- A part takes the state of the chat client (`@jrnxf/tiller/chat/client`) as props. It never calls the stream hook and never knows a URL.
- A part imports `@/components/ui/*` as each shadcn app does, and the item lists those ui items in `registryDependencies`. So each host gets them in its own style.
- The two items above `chat-elements` list it as `@tiller/chat-elements`. A host sets `"registries": { "@tiller": "<the build folder>/{name}.json" }` in `components.json`. shadcn 4.23.1 reads an absolute path or a URL there, not a relative path.
- What only tiller has stays in `web/src/components/run/`. It reaches the parts through these seams:
  - `renderers` of `Transcript`: a part for each kind of item that the host adds, by its `type`. tiller adds its pull request row and its failure row. A failure of a whole run is such an item, not `tail`: an item keeps its place when a later run comes after it, and the host owns its words and its retry.
  - `sessionItems` of the chat client: the items of one segment of a session (`MarkerItem`, `UserItem`, `TurnItem`, and an `EventItem` for each host event kind), with the host items placed by step. It builds the turns one run at a time, so a wait between two runs of one log counts in no turn. tiller passes its steers, refusals and network lines as host items.
  - `failure` of `Transcript`: a `TurnFailure` that says what shows at the failed step and after it. tiller gives its failure view and its retry card.
  - `card` of `ApprovalControlsContext`: a card of the host for approvals of its own kind. tiller gives its pull request review card.
  - `label` of `ComposerQueue`: the words after the count of the queue. tiller says "queued for the next step". The queue takes `QueueEntry` rows, which a queued draft of the session fits.
  - `outgoing` of `Transcript`: a list, one message for each draft on its way.
  - `queuedId` of a `user.message` event: the queued draft that a turn took for the message. A queued draft that leaves the queue shows as sending until a message names it, while a turn runs. A message with no `queuedId`, or a `session` frame in which no turn runs, ends the wait. A draft that leaves the queue in such a frame was removed, so it does not wait. A host that leaves the id out gets the wait ended at its next user message, so a removal on another device never leaves a message on its way for good. The page removes a queued draft with `removeQueued` of `useSession`, which drops the draft at once.
  - The `can`-style props of section 2 of the session contract. A missing function hides a control. A session that cannot do it now turns the control off.
- The `chat-wall` lint rule keeps each file of an item to what each host has. It reads `registry.json`, and it reports a file in a folder of the parts that no item lists.
- `bun run registry:build` builds the item JSON into `dist/registry/`. Preflight runs it, so a broken `registry.json` fails the check.

A host installs the items so:

1. In a checkout of this repository at a release tag, run `bun run registry:build`.
2. In the host, set the `@tiller` registry to the absolute path of `dist/registry/{name}.json`.
3. Run `bunx shadcn add <path>/chat-transcript.json <path>/chat-composer.json`.

The parts import the chat doors of `@jrnxf/tiller`. The app is not on npm, so the three items that need it list it as `@jrnxf/tiller@<URL of the .tgz file of the GitHub release>`, at the version of the checkout. `shadcn add` passes that entry to the package manager, which installs the release file (measured on 2026-12-25 with shadcn 4.24.1 and Bun 1.4.5). The `@jrnxf/tiller@` prefix keeps the package name in the entry, so the `chat-wall` lint rule still finds it.

## Options that lost

- **A `registry/` folder at the root, with the web app on an alias to it.** The web app then needs a new path alias in Vite, in its tsconfig and in the lint rules. The import paths in the source differ from the paths in a host, so the source is not what a host gets.
- **Built item JSON in git, or in the npm package.** The JSON holds each file again. Every change to a part then needs a build and a commit of the copy, and a check that the two agree. A host also cannot point a registry at `node_modules` by a relative path.
- **One item that holds every part.** A host that wants the transcript alone then gets the composer too.

## Consequences

- A change to a part changes the run page of tiller and each host at the next install. The screenshots of the run page are the check for tiller. The throwaway install is the check for a host.
- A ui part that tiller changed for itself cannot carry a part of an item. The "Latest" pill of the conversation moved from `ui/message-scroller` into `ConversationScrollButton` for this reason.
