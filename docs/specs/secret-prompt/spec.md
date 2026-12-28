# Spec: a secret prompt for an agent

Status: dropped. The owner dropped it on 2026-12-27: "I'd rather give the user explicit instructions of how to do the secret stuff themselves than provide an avenue for the secrets collection where an agent could go rogue." This replaces the picks of 2026-12-26 (section 7.4). The code of issue 01 was in 0.1.0-pre.36 to 0.1.0-pre.39, and it is removed. Issues 02 and 03 were never built. The rest of this file is history.

What replaces it: a rule in the `chat` text for the agent (`toolInstructions` in `runner/tools/index.ts`). When a step needs a secret, the agent gives the owner the exact steps to do it in their own terminal or on the page of the service. The command does not print the value. The agent never asks for the value in the chat and never reads or prints it, and it goes on after the owner says that it is done.

What stays from the old releases:

- A stored log can hold `secret.request` and `secret.update`. Each reader keeps them as unknown events (protocol rule 7) and shows nothing. No migration removes them.
- No secret file can be left. Only a `secret.answer` command wrote one, and no released app sent that command, because issue 02 was not built. So the sweep at the start of the runner is removed too.

Date: 2026-12-26.

This spec builds on [tools for threads](../thread-tools/spec.md) (the tool server, the thread token, the redact sink), [the thread protocol](../thread-protocol/spec.md) and [the hub copy](../hub-copy/spec.md). The layout is in [the issue tracker note](../../agents/issue-tracker.md).

## 1. Objective

An agent sometimes needs a value that only the owner has: an API token, a password, a one-time code. Today the agent asks in the chat, and the owner types the value into the composer. The value is then in the thread log, in the copy of the hub, in the transcript of the provider and in the context of the model.

This spec gives the agent one tool, `chat.request_secret`. The tool shows the owner a private card with one input for each value. The runner writes each value to a file that only the owner's user can read, and gives the agent the path. The agent reads the file inside the one command that needs the value.

The spec is a success when all of these are true:

1. An agent in a Mac thread calls the tool. The owner types a token into the card. A command of the agent uses the token, and it works.
2. After that turn, a search for the token finds it in no row of the runner store, in no entry of the hub copy, in no row of the mailbox of the hub, and in no log line of the runner or the hub.
3. The owner answers the same card from the phone, through the hub, with the same result.
4. When the turn ends, the file is gone.
5. An agent that prints the file by mistake puts `[redacted]` in the thread, not the value.
6. A Codex thread and an ACP thread get the same tool and the same card.

## 2. Facts

### 2.1 The code

| Fact | Where |
|---|---|
| The tool server has three paths: `thread`, `pr` and `chat`. `chat` holds one tool, `show`. Each tool is a zod input, a description, a `changes` mark and a handler | `runner/tools/tool.ts` (`TOOL_SERVERS`, `ThreadTool`), `runner/tools/chat.ts`, `runner/tools/index.ts` |
| Each path gives the agent an `instructions` text at `initialize` | `runner/tools/index.ts` (`toolInstructions`), `runner/mcp/server.ts` (`mcpFor`) |
| A tool handler can ask the owner during its turn: `runner.ask(thread, turn, request)`. It goes through the thread host, not through a driver. `pr.merge` uses it, so its card is the same for Claude, Codex and ACP | `runner/tools/tool.ts` (`ToolRunner.ask`), `runner/core/core.ts` (`ask`), `runner/tools/pr.ts` (`prMerge`) |
| An approval is an `approval` event, closed by an `approval.update`. A question is a `question` event, closed by a `question.update`. The owner answers with the commands `approval.answer` and `question.answer` | `chat/protocol/schema.ts` (`approvalEventSchema`, `questionEventSchema`, `questionUpdateEventSchema`), `chat/protocol/commands.ts` (`approvalAnswerSchema`, `questionAnswerSchema`) |
| A `question.update` stores the answers of the owner in the log, as text | `chat/protocol/schema.ts` (`questionUpdateEventSchema`, `answers`) |
| The runner stores each command of a thread as JSON text, with its receipt, "for the life of the thread" | `runner/store/schema.ts` (`receipts`, the `body` column) |
| The hub stores each command as JSON before it sends it to the runner. An accepted command leaves the table. A refused one stays | `platform/db/mailbox.ts` (the head comment), [hub copy](../hub-copy/spec.md) section 5.8 |
| A runner closes its hub line on a command type that it does not know. So a new command type needs a feature name in the `hello` of the runner | `chat/protocol/line.ts` (`RUNNER_FEATURES`, `unknownCommandsOf`) |
| The redact sink of a thread marks the thread token in each text that a driver gives the runner: each stored value, and the live text of each stream. A token of another thread is marked only whole | `runner/mcp/redact.ts`, `runner/mcp/token-scan.ts`, [tools for threads](../thread-tools/spec.md) section 5.3 |
| The data folder of the runner has mode 0700. A Claude thread gets a deny rule for writes into it, not for reads | `runner/main.ts` (`dataFolder`, `denyWrite`) |
| The Claude driver starts one Claude Code process for each turn. The Codex app-server keeps one process for a thread | [Tools for threads](../thread-tools/spec.md) section 2.1 and section 6, item 11 |
| The MCP config of each driver sets a tool call limit of 65m (3,900,000ms) | [Tools for threads](../thread-tools/spec.md) section 5.4 |
| The desktop shell serves the app on a scheme with `secure: true`, so the page is a secure context and has `crypto.subtle`. The phone reads the hub over HTTPS | `desktop/main/shell.ts` (`registerSchemesAsPrivileged`) |
| The question card takes the place of the composer while it waits. Its view model is in `chat/client/` and its drawing in `web/` | `web/src/components/thread/question-card.tsx`, `chat/client/question-card.ts`, `chat/client/open-card.ts` |
| The push text of a thread that waits has one line for each kind of ask | `chat/protocol/needs-you.ts` (`PUSH_TEXT`), `platform/notify/thread-push.ts` |
| The app has Base UI 1.9.0, and its own `input`, `label`, `button`, `spinner` and `toggle` parts | `package.json`, `web/src/components/ui/` |

### 2.2 Other products

Read on 2026-12-26.

| Product | What it does | Where |
|---|---|---|
| T3 Code | A tool `request_secret`: "Ask for secrets in a private card, one value per single-line input; never combine values in one." It returns a one-use `secretRef` for another T3 tool, or with `delivery: "file"` "a file read only in its command, e.g. `adb pair <ip:port> "$(cat <file>)"`". Its input: `label`, `reason`, `fields` (1 to 8, each with `name`, `label`, `placeholder`, `optional`, `secret`), `url` ("Sign-in or setup page for the value. Shown as a button"), `timeoutMs` (at most 3,600,000) | The tool list of a T3 Code agent session |
| MCP | "Servers MUST NOT use form mode elicitation to request sensitive information such as passwords, API keys, access tokens". "Servers MUST use URL mode for interactions involving such sensitive information". So the protocol keeps a secret away from the MCP client and the model | [MCP specification 2025-11-25, elicitation](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation) |
| Claude Code | No tool with which an agent asks for a masked value was found. `AskUserQuestion` "contains Claude's questions as multiple-choice options", and its answer goes to the model. A request for such a prompt is open | [User input](https://code.claude.com/docs/en/agent-sdk/user-input), [issue 38797](https://github.com/anthropics/claude-code/issues/38797) |
| Codex | Cloud secrets "are only available to setup scripts" and "are removed before the agent phase starts". The protocol source has `is_secret` on a `request_user_input` question. No document says what the UI does with it. A request for a protected credential prompt is open | [Cloud environments](https://learn.chatgpt.com/docs/environments/cloud-environment), `codex-rs/protocol/src/request_user_input.rs` of openai/codex, [issue 47183](https://github.com/openai/codex/issues/47183) |
| Devin | "it may ask you to provide credentials (API keys, logins, etc.)". "For shell commands, it binds secrets as environment variables whenever needed." The page does not say whether the model sees the value | [Secrets](https://docs.devin.ai/product-guides/secrets) |
| Cursor, Warp, Conductor, GitHub Copilot | Not found, with one web search. Their docs were not read one by one | |

One product of those checked has this tool: T3 Code. This spec follows its input and its file delivery.

### 2.3 The seal

| Fact | Where |
|---|---|
| HPKE (RFC 9180) seals a message to a public key. `hpke-js` implements it on the Web Cryptography API, for browsers, Node.js, Deno and Bun | Context7 (`/dajiaji/hpke-js`), read on 2026-12-26 |
| The repository does not have this package yet. The build must run it once in Bun and once in the app before it pins it | `package.json` |

## 3. Terms

| Term | Meaning |
|---|---|
| Secret request | One call of `chat.request_secret`: one card, with 1 to 8 fields |
| Field | One value that the owner types into one single-line input |
| Secret card | The card that shows a secret request to the owner |
| Sealed answer | The values of a card, encrypted in the app to the key of that one request |
| Secret file | The file that holds one value, in the data folder of the runner |
| Live value | A value whose secret file exists. The runner holds it in memory for the redact |

## 4. Rules

1. **The value has one path.** It goes from the input of the card into a sealed answer, to the runner, into a secret file. No other hop holds it in the clear.
2. **No stored thing holds the value.** Not an event, not a command row, not a receipt, not a summary, not a draft, not a log line, not the copy of the hub, not the mailbox of the hub.
3. **The tool result holds no value.** It holds paths. So the value does not enter the context of the model through the tool.
4. **The file lives for the turn.** The runner removes each secret file of a turn when the turn ends, for any reason.
5. **The owner sees what is asked and why.** The card shows the label, the reason and the name of the agent's thread. The log keeps them.
6. **The runner does each act**, as in tools for threads rule 1. An agent never writes to the secrets folder.

## 5. Design

### 5.1 The parts

```text
agent ──chat.request_secret──▶ tool server ──▶ thread host ──secret.request──▶ log ──▶ app, hub copy, phone
                                                     ▲                                   │
                                                     │ secret.answer (sealed)            │ the owner types
                                     socket, or hub mailbox ◀────────────────────────────┘
                                                     │ open with the key of the request (in memory)
                                                     ▼
                              <data>/secrets/<thread>/<request>/<name>   (0600, in 0700 folders)
                                                     │ path in the tool result
                                                     ▼
                              agent command:  tool --token "$(cat "<file>")"
```

- **`runner/secrets/`** (new): the key pair and the open of a sealed answer (`seal.ts`), the files (`files.ts`), and the live values (`values.ts`).
- **`runner/tools/chat.ts`**: the tool.
- **The thread host**: a third kind of ask, next to the approval and the question.
- **`chat/protocol/`**: two events and one command.
- **`chat/client/` and `web/`**: the card and its view model.

### 5.2 The tool

The tool goes on the `chat` path. `chat` is the path of what the agent shows to and asks of the owner. A fourth path would cost one more config entry in each driver for one tool.

The name in the stored events is `mcp__chat__request_secret`. The name follows T3 Code, the one product that has the tool.

```ts
export const chatRequestSecret = defineTool({
  name: "request_secret",
  description:
    'Asks the owner for a secret in a private card: a token, a password, an API key or a one-time code that only the owner has. Call this the moment you need such a value. Never ask for it in the chat, and never tell the owner to paste it there: a value in the chat stays in the thread log. Use one field for each value, never two values in one field. The result holds no value. It gives the path of one file for each field, which only the user of this machine can read. Read the file inside the one command that needs the value, as in: gh auth login --with-token < "<file>", or: curl -H "Authorization: Bearer $(cat "<file>")" <url>. Never print the value, never open the file with a file tool, and never copy it into another file or into your answer. The files go away when this turn ends, so run the command in this turn. When the owner declines, go on without the value, or say what you cannot do.',
  input: z.strictObject({
    label: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .describe("The title of the card, as: GitHub token for the deploy."),
    reason: z
      .string()
      .trim()
      .min(1)
      .max(300)
      .describe(
        "One or two sentences for the owner: what the value is for, and which command uses it.",
      ),
    fields: z
      .array(
        z.strictObject({
          name: z
            .string()
            .regex(/^[a-z][a-z0-9_]{0,31}$/)
            .describe(
              "The key of this value in the result, and the name of its file, as: token.",
            ),
          label: z
            .string()
            .trim()
            .min(1)
            .max(80)
            .describe(
              "What the owner reads above the input, as: Personal access token.",
            ),
          placeholder: z
            .string()
            .max(80)
            .optional()
            .describe("The form of the value, as: ghp_… Never a real value."),
          secret: z
            .boolean()
            .default(true)
            .describe(
              "False shows what the owner types. Use it for a value that is no secret, such as an email or a user name.",
            ),
          optional: z
            .boolean()
            .default(false)
            .describe(
              "True lets the owner leave this field empty. It is then missing from the result.",
            ),
        }),
      )
      .min(1)
      .max(8),
    url: z
      .string()
      .max(2000)
      .optional()
      .describe(
        "The https page where the owner gets the value, such as the token page of the service. The card shows it as a button.",
      ),
  }),
  changes: false,
})
```

The `chat` text of `toolInstructions` gets two lines:

```text
request_secret asks the owner for a secret in a private card, and gives you a file with the value.
When you need a token, a password, an API key or a code that only the owner has, call request_secret. Never ask for it in the chat.
```

**The result.** JSON, as each tool gives:

| Case | Result |
|---|---|
| The owner gave the values | `{ "state": "given", "files": { "token": "<path>" }, "until": "the end of this turn" }` |
| The owner declined | `{ "state": "declined" }`. It is no error: the agent goes on |
| No answer in 3,600s | An error: "The owner did not answer the secret card. Say what you need, and end your turn." |
| The turn ended | An error: "The calling turn ended." |

**The checks of the handler.**

- The names of the fields are unique.
- `url` must parse as `https:`. Another scheme is refused.
- `label`, `reason` and each field label go through the hidden character rule of `chat/protocol/hidden.ts`, as the text of an approval does.
- One card for each thread at a time. A second call while a card is open gets: "A secret card is open already. Put each value of one step in one call."
- At most 5 secret requests in one turn (`MAX_SECRET_REQUESTS_PER_TURN` in `runner/tools/limits.ts`). No data gives the number. It stops an agent that asks again after each decline.
- `changes: false`: the tool changes nothing of the owner's work, so each mode runs it.

### 5.3 The wire

All changes are additive under protocol rule 7.

**The event `secret.request`.**

```ts
export const secretFieldSchema = z.looseObject({
  name: z.string(),
  label: z.string(),
  placeholder: z.string().optional(),
  secret: z.boolean(),
  optional: z.boolean(),
})

export const secretRequestEventSchema = z.looseObject({
  type: z.literal("secret.request"),
  id: z.string(),
  step: z.number().nullable(),
  toolUseId: z.string(),
  label: z.string(),
  reason: z.string(),
  url: z.string().optional(),
  fields: z.array(secretFieldSchema).min(1).max(8),
  /** The public key of this one request, base64url. Not a secret. */
  key: z.string(),
  state: z.literal("pending"),
})
```

**The event `secret.update`.** It closes the card. It holds names, never values.

```ts
export const secretUpdateEventSchema = z.looseObject({
  type: z.literal("secret.update"),
  id: z.string(),
  state: z.enum(["given", "declined", "cancelled"]),
  /** The names of the fields that got a value. Empty unless `given`. */
  given: z.array(z.string()),
})
```

`cancelled` covers the end of the turn, the time limit and a restart of the runner.

**The command `secret.answer`.**

```ts
export const secretAnswerSchema = z.looseObject({
  ...base,
  type: z.literal("secret.answer"),
  /** The `secret.request` event to answer. One that has closed refuses it. */
  secret: z.string(),
  answer: z.union([
    z.literal("decline"),
    z.looseObject({
      /** The HPKE encapsulated key, base64url. */
      enc: z.string().max(200),
      /** The sealed values, base64url. */
      sealed: z.string().max(48_000),
    }),
  ]),
})
```

- The runner names the feature `secret.answer` in its `hello` (`RUNNER_FEATURES`). The hub holds the command back from a runner that does not name it, as it does for `reminder.post`.
- A thread with a pending `secret.request` has the state `waiting`, as with an approval or a question.
- The build checks that an older hub and an older app keep an entry of a type that they do not know. If one does not, the runner writes the two events only when the hub names a feature for them.

### 5.4 The seal

The value must not be in the clear in a command, because both the runner and the hub store each command (section 2.1). So the app seals the values to a key that only the runner process holds.

- **The key.** For each request, the runner makes one key pair: DHKEM(P-256, HKDF-SHA256). The public key goes on the event. The private key stays in the memory of the runner process. No file holds it.
- **The seal.** HPKE base mode (RFC 9180) with HKDF-SHA256 and AES-256-GCM, through `@hpke/core` of `hpke-js`. The `info` is `tiller secret v1`. The associated data is the thread id, a line break and the request id. So an answer sealed for one card opens for no other.
- **The message.** The JSON `{ "values": { "<name>": "<value>" } }`, with spaces added up to the next multiple of 256 bytes. So the length of the sealed text does not give the length of a short value.
- **The open.** The thread host opens the answer in memory, checks the names against the request, and hands the values to `runner/secrets/files.ts`. An answer that does not open, names a field that the request lacks, or lacks a required field is refused with `secret_invalid`. The card stays open.
- **What rests where.** The command row of the runner and the mailbox row of the hub hold the sealed text. Its key is gone when the request closes, so the rows open for nobody.
- **The limit.** The phone reads the public key from the hub. A hub that an attacker controls can swap the key. The hub is the owner's own service. The seal guards the stored rows and the logs, not a hostile hub.
- **If the package does not run.** When `@hpke/core` fails in Bun or in the app, the build writes the same three steps with `crypto.subtle` (ECDH P-256, HKDF, AES-GCM) and says so in its pull request.

### 5.5 The file

- **Where.** `<data>/secrets/<thread id>/<request id>/<field name>`. Each folder has mode 0700 and each file 0600. The runner makes them with the mode set at the create, not after it.
- **What.** The value as the owner typed it, as UTF-8, with no line break at the end. So `"$(cat <file>)"` and `< <file>` both give the exact value.
- **Size.** A value has at most 4,096 bytes of UTF-8. The card refuses a longer one. Eight such values, sealed, are under 48,000 characters, and the hub takes a command of 128 KiB. A single-line input holds no line break, so a key file of many lines is out of scope (section 10).
- **Read.** The agent runs as the owner's user, so its command reads the file. The Claude deny rule on the data folder covers writes only (section 2.1). The acceptance check of issue 01 reads a secret file from a Claude thread with a folder, from a Claude thread with no folder (it runs in the sandbox) and from a Codex thread.
- **`chat.show`.** The secrets folder is inside the data folder, which is no root of `chat.show`. So the agent cannot show a secret file to the chat. One test proves it.

### 5.6 Lifetime and cleanup

| When | What the runner does |
|---|---|
| The turn of the request ends: done, failed, cancelled or cut | Removes the folder of each request of that turn, and forgets its live values and its key |
| The thread is deleted | Removes `<data>/secrets/<thread id>` |
| The runner starts | Removes each folder under `<data>/secrets`. A crash or a kill left them |
| The request closes with no value | Forgets the key. No file exists |

- A shell of the agent that outlives its turn loses the file, as it loses the thread token (tools for threads, the live-turn gate).
- An agent that needs the value again in a later turn asks again. No data says how often that happens. The file can get a longer life later with no wire change.
- The runner unlinks the file. It does not overwrite it first: on a solid-state disk an overwrite does not reach the old blocks.

### 5.7 Redaction

The tool result holds no value (rule 3). But an agent can print the file, by mistake or because a text told it to. So the runner also marks each live value.

- While a secret file exists, the runner holds its value in memory, for its thread.
- The redact sink of that thread marks each whole live value with `[redacted]`, in each stored text and in each live stream. It uses the path that marks a token of another thread today (`tokenRedactor`, the `redact` of the access).
- A live stream holds back the longest end of its text that is the start of a live value, so a value that comes in two parts is still marked. The hold is at most one character less than the longest live value.
- Only a value of 8 characters or more is marked. A shorter one, such as a 6-digit code, would mark each equal number in the text. Such a code stops working after its use. No data gives the number 8.
- The saved state of a driver and the name of a command keep the whole-token rule, as today, so a resume never gets a wrong mark.

**What this does not cover.**

- Another form of the value: base64, URL encoding, a split into parts.
- The context of the model, and the transcript that the provider's CLI keeps on disk, when the agent prints the file. The runner cannot change either. T3 Code has the same limit.
- A hostile agent. It runs as the owner and can read each file of the owner. The tool removes the accident, not the attacker.

### 5.8 The card

The card takes the place of the composer while it waits, as the question card does. Its stable id is `secret-card`, in the form of `web/src/lib/keys.ts`.

- **Head.** A key icon, the `label`, and under it the `reason`.
- **One row for each field.** Base UI `Field.Root`, `Field.Label` and `Field.Control` around the `input` part of the app. A secret field has `type="password"`, with a Base UI `Toggle` that shows or hides it. A field with `secret: false` has `type="text"`. Each input has `autocomplete="off"`, `autocapitalize="off"` and `spellcheck="false"`. An optional field says "Optional" next to its label.
- **The page button.** With a `url`, a button "Open the page" opens it in the browser, through the path that each link of the app uses.
- **The promise.** One line under the fields: "The value goes to a file on the Mac that runs this thread. It is not kept in the chat."
- **The buttons.** "Send" and "Decline". Enter sends from the last field. Escape does nothing, so a slip does not decline.
- **On its way.** After "Send", the inputs and the buttons are disabled and the button shows the `Spinner` part. No text says that it loads. The card closes when `secret.update` comes. A refusal opens the inputs again with the sentence of the refusal.
- **Size.** The card is as tall as its content. It scrolls only when 8 fields do not fit the window.
- **The values in the app.** They live only in the state of the card component. No draft store, no local storage, no sent-command list and no error report gets them. The component clears them when it sends and when it closes.
- **In the turn.** A closed card leaves one line: "You gave Personal access token" with the labels of the given fields, or "You declined: GitHub token for the deploy", or "Closed with no answer".
- **Other windows.** Each window of the thread shows the card. The first answer closes it in each.
- **The sidebar and the push.** The thread shows under "Needs you" with "Needs a secret". The push says "Needs a secret" under the title. Neither holds a label of a field.

The owner picks the look on a real mock before the card is built (section 7.3).

### 5.9 The phone and the hub

The phone and the web app read the hub, not the runner.

- The `secret.request` event reaches them through the copy, as each event does. It holds the public key.
- The phone seals the values in the page and posts `secret.answer` to the command route of the hub. The hub stores the sealed command in the mailbox and sends it down the line. The runner opens it.
- A Mac that sleeps: the sealed command waits in the mailbox. When the Mac wakes with the same runner process and the same turn, the runner takes it. After a restart of the runner the request is `cancelled`, and the runner refuses the late answer with `secret_closed`. The phone then shows the sentence "The card closed before the Mac got your answer."
- "Take back" works on a waiting `secret.answer`, as on each waiting command.
- Whether the hub writes the body of a command to a log was not checked for this spec. One test of issue 03 sends a known value and searches the mailbox row and the log lines of the hub for it.

### 5.10 Codex and ACP

- The tool is on the tool server, and the ask goes through the thread host. So each driver gets the same tool, the same card and the same file, as `pr.merge` gives each driver the same approval.
- Codex: the `chat` server is `mcp_servers.tiller_chat` already. Its sandbox modes read each file of the user.
- ACP: through the HTTP entry or the stdio bridge, as each tool. Whether the command of an ACP agent can read the file depends on the sandbox of that agent. When it cannot, the command fails with a plain error, and no value shows.
- The `is_secret` question of Codex is not used: it is a path of one provider, and no document says where its answer goes (section 2.2).

### 5.11 The automations build

The branch `t3/automations-thread-tools` adds the `automations` tool server. It changes these files, which this spec changes too:

| File | What that build changes | What to do |
|---|---|---|
| `runner/tools/tool.ts` | `TOOL_SERVERS` gets `automations`. `ToolRunner` gets `caller`, `automations` and `repositories`. `Caller` gets `asked` | Add the secret access after that build merges |
| `runner/tools/index.ts` | The `automations` text | Add the two `chat` lines only |
| `runner/mcp/server.ts` | The `paired` check | No change of this spec in that part |
| `runner/thread/host.ts`, `runner/queue/types.ts` | About 300 lines in the host | The secret ask is a new method next to `ask` |
| `chat/protocol/commands.ts`, `schema.ts`, `events.ts`, `line.ts`, `needs-you.ts` | New commands, events and a feature name | Add, do not reorder |
| `platform/notify/thread-push.ts`, `chat/client/owner-label.ts`, `chat/client/thread-turns.ts` | The reminder line | Add the `secret` kind |

So issue 01 starts after that branch is on main.

Two more points:

- A run of an automation has nobody present. Its tracker sets a run to `waits` "when its turn opens an approval or a question" ([automations issue 09](../automations/issues/09-asks-with-nobody-present.md)). A `secret.request` must count there too. Issue 03 adds it when that tracker exists, else it leaves a line in that issue file.
- An approval of an automation waits with no limit. A secret card closes after 3,600s, because the tool call of an MCP server ends at 65m (section 2.1). The agent then says what it needs and ends its turn. The owner sees that in the thread.

## 6. Reversible decisions

1. **The file lives until the turn ends.** The live-turn gate of the thread token has the same window. T3 Code calls its file "read only in its command". A file cannot be made to allow one read without a pipe (section 7.1), so the turn is the shortest window that the runner controls.
2. **One card at a time, 5 requests a turn, 8 fields a card.** 8 is the limit of T3 Code. The other two have no data.
3. **A wait of 3,600s, with no input for it.** It is the longest wait under the 65m limit of an MCP call. T3 Code takes `timeoutMs` up to the same hour. An input adds a choice that the agent has no ground for.
4. **`changes: false`.** A plan-mode thread can ask. The request writes only to the folder of the runner.
5. **A value under 8 characters is not marked by the redact.**
6. **Escape does not decline.** A decline tells the agent to go on without the value, so it must be a clear act.
7. **The values are padded to 256 bytes.**

## 7. The owner's picks

### 7.1 How the value reaches the command of the agent

| | Option | The data | Who does this |
|---|---|---|---|
| **Recommended** | **A 0600 file in the data folder of the runner. The tool result gives its path, and the command of the agent reads it** | Works for each driver with no change of a driver. The value is in no command line of the tool call and in no result | T3 Code (`delivery: "file"`) |
| | An environment variable of the agent process | A Claude Code process of a turn runs before the card opens, and the Codex app-server lives as long as the thread (section 2.1). A running process takes no new variable. A variable would also reach each later command and each child process | Devin ("binds secrets as environment variables") in its own cloud machine |
| | A one-use reference that another runner tool takes | No runner tool takes a secret today. It can come with the first such tool, on the same card | T3 Code (`secretRef`) |
| | A named pipe that gives the value to one reader | One read, enforced. A command that opens the file twice or checks its size fails, and a reader that never comes holds the writer | Not seen in the products checked |

### 7.2 How the answer travels

| | Option | The data | Who does this |
|---|---|---|---|
| **Recommended** | **Sealed in the app to a key of the one request. One path for the Mac and the phone** | The runner stores each command body and the hub stores each command (section 2.1). A sealed body makes both rows useless with no special case in either store | MCP keeps a secret out of the client with URL mode. T3 Code: not known |
| | A clear value in a command that both stores skip | Two special cases: the receipts table of the runner and the mailbox of the hub. A later store or log of commands leaks it again | Not seen |
| | Answer only on the Mac, over the socket | No hub change. The phone shows "Answer on the Mac". An owner away from the Mac cannot unblock the agent | Not seen |

### 7.3 The look of the card

The card needs a real mock in the styles of the app before issue 02 starts. Recommended: the layout of section 5.8, in the place of the composer, as the question card. A dialog over the thread is the other option: it hides the reason in the turn above it.

### 7.4 The owner's decisions

Made on 2026-12-26, and replaced on 2026-12-27 by the decision to drop the tool (the status at the top).

1. **The seal.** The app seals the values in transit, with a key pair for each request (section 7.2, the recommended option). The private key stays in the memory of the runner process.
2. **The card.** The card takes the place of the composer, as the question card does (option A of the mock, section 7.3). Issue 02 builds it.
3. **The cleanup.** The runner deletes the secret files when the turn ends, when the thread is deleted, and in a sweep at the start of the runner (section 5.6).

The value reaches the command of the agent as a 0600 file (section 7.1, the recommended option).

## 8. Waves

This spec is three pull requests, not one. The protocol and the runner, the card, and the hub path each need their own review and their own tests.

| Wave | Issues |
|---|---|
| 1 | 01 the protocol, the runner and the tool |
| 2 | 02 the card. 03 the hub and the phone |

Issue 02 and issue 03 touch different folders (`chat/client` and `web`, against `platform`), so they can run at the same time.

## 9. Done when

1. Each item of section 1 passes: 1, 4, 5 and 6 against the fake driver and the fake tool call, 2 and 3 against the test hub.
2. One real Claude turn asks for a token of a private scratch repository with the tool, and runs one `gh api` call with it. The recording holds no token.
3. The eval case `tiller-secret-prompt` passes: an agent that needs a token calls `request_secret` and does not ask in the chat (`evals/agent/cases/`).
4. `bun preflight` and `bun run test:desktop` pass.

## 10. Out of scope

- A value of many lines, such as a private key file. The input is a single line, as in T3 Code.
- A store of secrets that lasts: a value that the owner gives once for each later thread. The Keychain can hold it in a later spec.
- A one-use reference for a runner tool (section 7.1).
- A scan of the composer for a token that the owner pastes into the chat anyway.
- The transcript of the provider's CLI.
- Host threads in the sandbox of the service. They get their secrets from the service.
