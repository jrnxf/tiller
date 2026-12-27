# Spec: notes on any output

Status: approved. The owner decided the five choices of section 7 on 2026-12-21. Section 6 holds the reversible choices of this spec. Nothing in it is built. 8 issue files are in `issues/`.
Date: 2026-12-21.

This is the eighth of eight specs for threads that a person drives (decision [0014](../../decisions/0014-thread-system-plan.md), decision 1). It builds on [the thread protocol](../thread-protocol/spec.md), [the runner](../runner/spec.md), [the desktop shell](../desktop-shell/spec.md) and [the screens of a thread](../thread-screens/spec.md). Each of those specs names this spec as the owner of the shape of a note. The layout is in [the issue tracker note](../../agents/issue-tracker.md).

## 1. Objective

Decision [0013](../../decisions/0013-product-scope.md), item 4, keeps one mechanic for all output: the owner selects a part of a message, a diagram, a diff or a rendered page, and writes a note on it. Several notes go in one send. Pages and diagrams use the page layer that the owner built. Decision 0014 puts notes after the protocol, beside the other specs.

The protocol spec gives `user.message` a `notes` field and leaves its shape to this spec (thread protocol 5.2). A `user.message` is an entry of the log, and an entry never changes (thread protocol, rule 5). So the shape of a note stays in each log for good. That makes the shape the costly part of this spec.

This spec gives:

- **The shape of a note on the wire**, on the draft, on the queued draft and on `user.message`.
- **The anchor of each kind of output**: a part of the text of a message, lines of a diff, and a part of a rendered page or diagram.
- **The notes in the composer** before the send, and in the bubble of the sent message.
- **The prompt text** that the runner makes from the notes for the agent.

The spec is a success when all of these are true:

1. The owner selects a sentence in an answer of the agent, writes a note, selects three lines of a diff in a tool step, writes a second note, and sends both with one message. The agent gets both, with the place and the selected part of each.
2. The bubble of the sent message shows both notes. A click on a note scrolls to its target and marks it.
3. A note survives a reload, the queue and a restart of the runner, with no change to its text or its anchor.
4. The owner picks an element of an agent page in its frame, and the note names that element. No script of the page runs with access to the app.
5. An old log that holds an anchor kind that the app does not know still loads. The bubble shows that note as its text and its copy.

## 2. Facts

### 2.1 The code and the wire

| Fact | Where |
|---|---|
| `draftSchema` is a loose object of `id`, `text` and optional `attachments`. `queuedDraftSchema` adds `draftId`. `userMessageEventSchema` holds `text`, `draftId`, `queuedId`, `attachments` and `command`. None has `notes` yet | `chat/protocol/schema.ts` (`draftSchema`, `queuedDraftSchema`, `userMessageEventSchema`), `chat/protocol/session.ts` lines 55 to 101 |
| `message.send` carries a `draft` and `how` (`auto`, `steer`, `interrupt`). `thread.create` carries its first message as a `draft` | `chat/protocol/commands.ts` (`messageSendSchema`, `threadCreateSchema`) |
| The queue writes the `user.message` from the draft. It copies `text`, the draft id, the queued id, the attachments and the command id, field by field | `runner/queue/queue.ts` (`start`) |
| The Claude driver sends `message.text` as the content of the user message, at the start of a turn and in a steer. It refuses attachments for now | `runner/drivers/claude/driver.ts` (`userMessage` lines 176 to 186, `begin` line 712, `steer` line 757, `noAttachments` lines 286 to 292) |
| The thread protocol already has a `note` event: a steer that the host gives the agent with the next tool result. It is not a note of this spec | `chat/protocol/events.ts` (`NoteEvent`, line 298) |
| An attachment is a reference: `id`, `name`, `kind` (`image` or `file`) and `bytes`. The bytes live with the source that the app talks to | `chat/protocol/events.ts` (`AttachmentRef`), thread protocol 5.9 |
| A text step keeps its whole text in `step.end.text`. A tool step keeps its output text in `tool.result.output`. Deltas are not stored | `chat/protocol/events.ts` (`StepEndEvent`, `ToolResultEvent`) |
| The runner sends the hub at most 500 entries and at most 1 MB in one `entries` frame. The size limit of one entry is 64 KiB, and the runner refuses a `user.message` over it | Thread protocol 5.7 and 5.15 |
| The drafts store keeps the text of each draft only, under the key `tiller.thread.drafts.v1`, for 50 threads | `chat/client/drafts.ts` |
| A diff line has the number of the line in the new file only. A removed line has `null` | `chat/client/steps.ts` lines 226 to 237 (`DiffLine`) |
| Messages render with streamdown. Raw HTML stays text, because rehype-raw is out of the plugins. Diagrams do not render in a message today | `web/src/components/ai/markdown.tsx` (lines 25 and 78 to 79) |
| The Markdown view of the review reads the source line of each Markdown node, from `position.start.line` | `web/src/components/review/markdown-view.tsx` lines 13 to 45 |
| An agent page renders in a frame through `srcdoc`, with no `allow-same-origin` and no `allow-scripts`. The app policy is `script-src 'self'`, and a `srcdoc` frame inherits it. No screen shows an agent page yet: the runner serves no attachments | `web/src/components/agent-html.tsx`, desktop shell 5.3, runner issue 08 |
| A reference to another thread is a link in the text. The runner adds a reference block after the text when it hands the message to the driver. The block is not stored | Thread tools 5.10, question 7.5 and reversible decision 15 |
| The field of the composer has the placeholder "Message, or select text in an answer to add a note". The bubble of a message shows its text, its attachments and its notes | Thread screens 5.3 item 1 and 5.6 |

### 2.2 The owner's page layer

Decision 0013 names a page layer that the owner built for notes on pages. Its source was read for this spec, at its main branch on 2026-12-21.

| Fact | Where |
|---|---|
| The layer is one script of 1,518 lines with no dependency. The script runs inside the page and talks to the shell around it only by `postMessage` | The SDK file of the layer, its header comment |
| The shell shows the page in a frame with `sandbox="allow-scripts"` and no `allow-same-origin` | The shell page of the layer |
| A text note keeps a selector of the nearest named element, its tag, the quote (at most 500 characters), and 30 characters of context before and after | The SDK file |
| An element note keeps the selector, the tag, the first 120 characters of the element text, and a list of more selectors for a group pick | The SDK file |
| A selector comes from an `id` or a stable `data-*` attribute first, then a path | The selector file of the layer |
| The text for the agent is a numbered list. Each item gives the selector, the quote (with context when the quote is short), the source line when known, and the comment. A note with no comment says "(no comment)" | The format function of the layer |

### 2.3 T3 Code

Read from a clone at commit `05e7ba59` (2026-11-25, version 0.1.13 nightly).

| Fact | Where |
|---|---|
| A user message carries a list of context records. The kinds are image, file, terminal, element, preview annotation, review comment, mention, skill, thread, environment and response | `packages/contracts/src/composerContext.ts` line 21 |
| A review comment record keeps the section, the file path, a start and an end index of rows, a range label, the comment text and a copy of the diff | `packages/contracts/src/composerContext.ts` line 182 |
| The caps: 16,000 characters of review text, 32,000 of review diff, 8,000 of preview comment, 200 records on one message | `packages/contracts/src/composerContext.ts` lines 45 to 47 and 298 |
| A record of an unknown kind is kept as its payload. "Undecodable records are dropped, not fatal." | `packages/contracts/src/composerContext.ts` lines 260 and 314 |
| A citation of an answer keeps the thread, the message, the quote (at most 8,000), the comment, start and end offsets, and 32 characters before and after. "Positions are UTF-16 offsets, not Markdown offsets." | `packages/contracts/src/assistantCitations.ts` lines 4 to 10 |
| The old form put each context as a tag inside the message text (`<review_comment>`, `<element_context>` and others). A 439-line parser still reads it: "Converts in memory on read; never rewrites event history." | `packages/shared/src/composerContextLegacy.ts` lines 13 and 21 to 29 |
| The provider gets the text with a marker for each record, then a `<t3_context version="1">` block after the text. The tags in a payload are escaped "so payload text cannot close the envelope and forge records" | `packages/shared/src/composerContextReferences.ts` lines 226, 246, 330 and 394 |
| A context lands as a chip at the cursor, inside the text. "If the source is unavailable or has changed, the saved quote remains readable." | `docs/user/composer.md` lines 143 to 157 and 349 to 355 |
| An HTML render runs its scripts in a frame with `allow-scripts allow-forms allow-popups allow-downloads` and no `allow-same-origin`. "Scripts run inside the page, but it is sandboxed away from T3 Code and your session." | `apps/web/src/components/guest/GuestHtmlRender.tsx` line 93, `docs/user/html-renders.md` line 5 |

### 2.4 Other products

| Product | What it does | Source |
|---|---|---|
| Claude Code desktop | "Hover over a line and click the +" to comment. "After adding comments to multiple lines, submit all comments at once" with Cmd and Enter. "Claude reads your comments and makes the requested changes" | [Desktop: review changes with diff view](https://code.claude.com/docs/en/desktop), read for this spec |
| GitHub | A review comment names `path`, `line`, `side` (`LEFT` for the old file, `RIGHT` for the new), `start_line`, `start_side` and `commit_id`. "`position` ... is closing down. Use `line` instead." | [REST: pull request review comments](https://docs.github.com/en/rest/pulls/comments), read for this spec |
| W3C Web Annotation | A selector names a part of a resource: a text quote (exact, prefix, suffix), a text position (start, end), a CSS selector, an SVG shape, or a fragment | [Web Annotation Data Model](https://www.w3.org/TR/annotation-model/), read through a model summary only |
| Codex app | A review pane takes a note on a line of a diff | [Code review](https://learn.chatgpt.com/docs/code-review?surface=app), from the research of the build plan, not opened again |
| Vibe Kanban | Notes on lines of the changes of a workspace | [Changes](https://vibekanban.com/docs/workspaces/changes), from the research of the build plan, not opened again |
| Conductor | Comments on lines of the diff viewer | [Diff viewer](https://conductor.build/docs/reference/diff-viewer), from the research of the build plan, not opened again |
| Zed | "Add selection to thread" puts a selection of a file into the agent panel | [Agent panel](https://zed.dev/docs/ai/agent-panel), from the research of the build plan, not opened again |

The build plan counts notes on diff lines in 5 of 6 products and a stated batch send in 2 of 6. No product checked takes a note on a part of an answer, a diagram or a page, except T3 Code (citation of an answer, preview annotation) and the owner's page layer.

## 3. Terms

- **Note**: the owner's comment on one part of the output, with an anchor. A message holds a list of notes. It is not the `note` event of a turn (section 2.1).
- **Anchor**: what a note points at. It has a kind: `text`, `diff` or `page`.
- **Target**: the part of the output that an anchor points at.
- **Copy**: the selected part, kept in the anchor, so a note reads well when its target is gone or changed.
- **Tray**: the row of note chips above the field of the composer, before the send.
- **Page**: an agent page or a diagram, rendered in a frame. The page layer runs in it.

## 4. Rules

1. **A note never needs its target to be read.** The anchor holds a copy. The agent, the bubble and a hub copy read the note with no other entry and no file.
2. **The text of a message stays as the owner wrote it.** The runner makes the prompt text of the notes at the hand-off to the driver. It stores none of it.
3. **The shape only grows.** A new anchor kind or a new field is optional (thread protocol, rule 7). A reader keeps an anchor of a kind that it does not know, and shows the note with its text and copy.
4. **No script of a page reaches the app.** A page frame never gets `allow-same-origin`. The page layer and the app talk only by `postMessage`, and the app checks each message.
5. **One send, one message.** The notes of a send go in the `user.message` of that send. There is no other event for a note.

## 5. Design

### 5.1 The parts

| Part | Where | What it does |
|---|---|---|
| The schema | `chat/protocol/schema.ts`, `chat/protocol/session.ts` | `noteSchema` and `anchorSchema`. `notes` on `draftSchema`, `queuedDraftSchema` and `userMessageEventSchema` |
| The queue | `runner/queue/queue.ts` | Copies `notes` from the draft into the queued draft and into the `user.message` |
| The prompt text | `runner/notes/prompt.ts` (new) | Makes the notes block of section 5.8 from a list of notes |
| The driver | `runner/drivers/claude/driver.ts` | Sends the text and the notes block, at the start of a turn and in a steer |
| The composer model | `chat/client/composer.ts`, `chat/client/drafts.ts` | Holds the notes of the draft. A draft with notes and no text can send |
| The selection | `web/src/components/notes/` (new) | The "Add note" button, the note popover, the anchor of each kind |
| The page layer | `web/public/page-layer.js` (new, a build file of the app) | The script in a page frame that reports a text or an element pick |
| The tray and the bubble | `web/src/components/thread/thread-composer.tsx`, the message renderer | The chips before the send, and the list of notes after |

### 5.2 The note on the wire

A note is a loose object (thread protocol, rule 7). The draft, the queued draft and `user.message` each get an optional `notes` list.

```ts
type Note = {
  /** Made by the app. Unique in its message. */
  id: string
  /** The owner's comment. It may be empty. At most 8,000 characters. */
  text: string
  /** What the note points at. */
  on: Anchor
}

type Anchor = TextAnchor | DiffAnchor | PageAnchor
```

The anchor kinds are in sections 5.3 to 5.5. Each kind keeps a copy of its target (rule 1, question 7.2).

The limits:

- At most 200 notes on one message, as T3 Code (section 2.3).
- At most 8,000 characters of comment, as T3 Code.
- The copy caps of each kind, in sections 5.3 to 5.5.
- The whole `user.message`, with its text and its `notes`, fits in the entry limit of 64 KiB (thread protocol 5.15). This cap follows that limit: the runner refuses a larger message with `message_too_large`. The cap of 512 KB of the first draft no longer holds.

The app checks the limits before the send. The runner checks them again when it takes `message.send`, and refuses the command with a reason when one fails. The composer shows the reason.

An app that reads an anchor of an unknown `kind` keeps it (rule 3). The schema parses `on` as a union with a loose fallback of `{ kind: string }`, the way the protocol keeps an unknown event.

### 5.3 A part of the text of a message

The owner selects text in an answer, in a thinking block, or in the output of a tool. The target is the stored text of one entry: `step.end.text`, or `tool.result.output`. That text never changes (thread protocol, rule 5). So offsets in it stay true.

```ts
type TextAnchor = {
  kind: "text"
  /** The seq of the entry that holds the text. */
  seq: number
  /** UTF-16 offsets in the stored text of that entry. */
  start: number
  end: number
  /** The selected text. At most 8,000 characters. */
  quote: string
  /** Up to 32 characters before and after the quote. */
  prefix: string
  suffix: string
}
```

The offsets are offsets in the stored Markdown source, not in the rendered text. T3 Code takes UTF-16 offsets for a citation (section 2.3), and W3C pairs a text position with a quote (section 2.4). The app maps the DOM selection to the source with the source position of each Markdown node, as the review Markdown view does with lines (section 2.1). Where the map fails, as in a table cell, the app keeps the quote and the nearest node bounds. The quote, the prefix and the suffix still find the place.

A note on the owner's own message is not offered. The owner wrote that text, and no comparable product offers it.

### 5.4 Lines of a diff

The owner selects lines of a diff. A diff shows in a tool step (an edit or a write of the agent), and later in the full-screen review of changes (section 10).

```ts
type DiffAnchor = {
  kind: "diff"
  /** The path of the file, from the root of the place of the thread. */
  file: string
  /** The side of the end line: the old or the new file. */
  side: "old" | "new"
  /** The side of the start line. Set only when it differs from `side`. */
  startSide?: "old" | "new"
  /** `start` is a line of the `startSide` file (or of `side` when unset). `end` is a line of the `side` file. */
  start: number
  end: number
  /** Where the diff came from. */
  source: { seq: number } | { commit: string }
  /** The selected lines as diff text, with + and - marks. At most 32,000 characters. */
  lines: string
}
```

A note names lines in a file, with a side for each end of the range, as GitHub and GitLab do (question 7.5). `source` names the tool entry of the diff, or the commit of a branch diff for the review screen. Line numbers let the agent open the file. They also stay true when the view changes from unified to split.

A range can start on a removed line and end on an added line. Then `startSide` is `"old"` and `side` is `"new"`, so each number is a true line of its file. GitHub stores `start_side` and `side`, and GitLab stores a `type` for the start and for the end. The log keeps the numbers for good, so the anchor never stores a number that is not a line of its file. When both ends are on one side, `startSide` is left out.

`file` is the path on the side of the end line. A renamed file keeps its new path when the range ends on an added line, and its old path when the range ends on a removed line. GitLab keeps both paths. The copy shows both when they differ.

A note on a whole file needs no field today. GitHub has `subject_type: file`, and Gerrit makes a file comment when no line is set. The shape can grow to take it later (rule 3).

`DiffLine` needs the old line number. The diff issue adds `oldLine` to each `same` and `removed` line in `chat/client/steps.ts`. A line after a cut keeps `null`. A selection whose end has no number on its side takes the nearest known number of that side, and the copy shows the lines.

The old line numbers come from the `diff` of the `tool.result` (thread protocol spec 5.2): unified diff text with the start lines of both files in each hunk head, as the Codex app-server sends a diff for each file and GitHub keeps `diff_hunk`. The Claude driver fills it from the hunks of an Edit or Write result. A result with no `diff` (an older runner, a recording, a result whose tool gives no hunks, or a diff over 32,000 bytes of JSON) shows the diff of the input with no old numbers, as today.

### 5.5 A part of a page or a diagram

A page is a rendered agent page (an `.html` attachment) or a diagram. The page layer runs inside its frame (question 7.4). The layer reports a pick to the app. The app makes the anchor.

```ts
type PageAnchor = {
  kind: "page"
  /** The page. */
  page: { attachment: string } | { seq: number; block: number }
  /** A CSS selector of the element, from the page layer. */
  selector: string
  /** The tag of the element, lower case. */
  tag: string
  /** A text pick: the quote and its context. */
  quote?: string
  prefix?: string
  suffix?: string
  /** An element pick: the first 120 characters of the element text. */
  label?: string
  /** A group pick: the selectors of the other elements. At most 50. */
  more?: string[]
}
```

- `page.attachment` names the attachment id of an agent page. An attachment id never names new bytes: a changed page is a new attachment with a new id. So the id pins the version of the page that the note saw, as a W3C "State" does.
- `page.seq` and `page.block` name a diagram: the fenced block number `block` (from 0) in the text of entry `seq`. The diagram renderer is out of scope (section 10). This anchor lets a note name a diagram once one renders.
- A text pick keeps a quote of at most 500 characters, as the page layer does (section 2.2), with 32 characters of context before and after. The page layer keeps 30. The app asks it for 32, so one matcher serves the text anchor (section 5.3) and the page anchor, as T3 Code and Hypothesis use 32.
- An element pick keeps the label. A diagram node is an element of its SVG, so a pick of a node works the same way.

The selector comes from the page layer: an `id` or a stable `data-*` attribute first, then a path. The selector may break when the agent changes the page. The quote and the label still name the part (rule 1).

**The page frame boundary.** These three notes come from the review of question 7.4. The page issue builds each one and tests it.

1. **The opaque origin is the boundary, not the inherited `'self'`.** A `srcdoc` frame inherits `script-src 'self'`, and `'self'` passes any script file that the app origin serves. An agent attachment may later be one of those files. So the app puts a CSP `meta` element with a fresh nonce at the top of each `srcdoc`, and gives that nonce only to the `<script>` tag of the page layer. A script must then pass two policies: the inherited one and the nonce one.
2. **The scripts of the page do not run.** The nonce blocks them. A chart or a diagram that draws with a script shows nothing. T3 Code and MCP Apps run the scripts of a page. Whether this app runs them is a product choice of its own, and this spec does not make it.
3. **A message from the frame may add a note to the tray. It never sends one.** Only the owner's own action in the app sends a message. The app checks each message from the frame (rule 4).

### 5.6 The selection and the popover

All three kinds use one flow. This follows the owner's page layer, T3 Code ("Cite in composer") and Claude Code desktop (the + on a line).

1. The owner selects text in an answer or in tool output. An "Add note" button shows beside the end of the selection.
2. In a diff, the owner clicks a line number. A shift click extends the range. An "Add note" button shows on the last line.
3. In a page frame, a "Pick" switch in the header of the frame turns on the element pick of the page layer. A text selection in the page needs no switch.
4. "Add note" opens a small popover with a field and the first line of the copy.
5. Enter adds the note to the tray. Cmd and Enter adds it and sends the message with all its notes, as the submit of Claude Code desktop. Escape closes the popover with no note.

The selection stays marked in the output while its note is in the tray, so the owner sees what each note covers.

On the phone, a long press selects text, and the menu gains "Add note". A tap on a diff row picks it and opens a short sheet with 48px buttons: "Line above", "Line below", "Add next line" and "Add a note". A drag on the line numbers still picks a range. The page pick is the same switch.

### 5.7 The tray and the bubble

**Before the send.** The tray is a row of chips above the field. A chip shows its note number, an icon of its kind, the place (`main.ts:12-18`, "Answer, turn 3", `#pricing h2`), and the first words of the comment, or of the copy when the comment is empty. A click on the chip opens its popover to edit. An × removes it. The tray wraps to a second row, then scrolls. Notes do not go in the text (question 7.3).

The notes stay with the draft. The drafts store moves to `tiller.thread.drafts.v2`, with `{ text, notes }` for each thread, and reads a v1 entry as text with no notes. The rename of the keys to `tiller` removed that read, because nothing writes a v1 entry under the new name. A draft with notes and no text can send.

**In the queue.** A queued draft carries its notes. The queue row shows "+ 2 notes" after its text.

**After the send.** The bubble shows the text, then the attachments, then a list of the notes. Each note shows its number, the place, the copy in two lines at most, and the comment. The number is the `n` of the prompt text (section 5.8), so the owner can write "do note 2 first" in plain text, as Cursor shows numbered pins. A click on a note scrolls to the target and marks it for 2s. When the target is gone (an entry outside the loaded range, a page that was not served), the note shows its full copy in place.

### 5.8 What the agent gets

The runner makes the prompt text at the hand-off to the driver, in the same place as the reference block of thread tools 5.10. It stores none of it (rule 2). The text of the message comes first. The notes block comes after it:

```text
<owner text>

<notes count="2">
<note n="1" kind="diff" file="runner/queue/queue.ts" side="new" lines="128-142">
<selected>
+    const entry = {
+      type: "user.message",
</selected>
<comment>Copy the notes here too.</comment>
</note>
<note n="2" kind="text" turn="3">
<selected>The queue writes the message from the draft.</selected>
<comment>Is this still true after a restart?</comment>
</note>
</notes>
```

- A `diff` note gives the file, the side and the lines. When the two ends differ, it also gives `start-side`. The agent can open the file.
- A `text` note gives the turn and the kind of entry (`answer`, `thinking` or `tool output`, with the tool name).
- A `page` note gives the page name, the selector, and the quote or the label. A group pick lists its other selectors.
- A note with no comment gives `<comment/>`. The selected part is then the message.
- The runner escapes `<` and `>` in each copy and each comment, so a payload cannot close a tag and forge a note. T3 Code does the same (section 2.3).

The block is the same for a steer. The Codex and ACP drivers get the same text: notes need no feature of a provider.

### 5.9 The map to the wire

| Change | Wire | Where |
|---|---|---|
| `notes` on the draft | Optional field of `draftSchema` | `chat/protocol/schema.ts` |
| `notes` on the queued draft | Optional field of `queuedDraftSchema` | `chat/protocol/schema.ts` |
| `notes` on `user.message` | Optional field of `userMessageEventSchema` | `chat/protocol/schema.ts` |
| `noteSchema` and `anchorSchema` | New. Exported for the app, the runner and a hub | `chat/protocol/schema.ts` |
| `Draft`, `QueuedDraft` and `UserMessageEvent` | Gain `notes?: Note[]` | `chat/protocol/session.ts` |

`message.send` and `thread.create` carry the notes inside the draft, so neither command changes.

## 6. Reversible decisions

These do not change a wire, a stored format or a security boundary. Each one can change later in one issue.

1. **The notes block goes after the text, as tags.** T3 Code puts its context block after the text, and the owner's page layer puts a numbered list there (section 2.2). Tags give the agent clear bounds for the copy. The block is not stored (rule 2), so its form can change in the runner alone.
2. **Enter adds a note, and Cmd and Enter adds it and sends all.** Claude Code desktop submits all comments with Cmd and Enter. The owner adds several notes before one send (decision 0013, item 4).
3. **A note may have no comment.** T3 Code and the owner's page layer both allow it. A selection alone often says "this part".
4. **A message may have notes and no text.** Claude Code desktop sends comments with no other message. The prompt text still has the notes block.
5. **The notes stay with the draft across a reload.** The draft text stays already (thread screens 5.6). A lost set of notes costs more than a lost sentence.
6. **No notes on the owner's own messages.** No comparable product offers it.
7. **One "Add note" button for all three kinds.** T3 Code and the page layer show one button at a selection. One flow is one thing to learn.
8. **The tray shows chips above the field.** T3 Code shows context as chips. The field stays plain text (question 7.3).
9. **The runner checks the limits again.** A second app or the phone may send a bad draft. A refusal with a reason costs one round trip. A log entry over the frame limit costs the hub copy.
10. **The cap of the serialized notes follows the entry limit.** The first draft took 512 KB, half of the 1 MB `entries` frame. The protocol then set an entry limit of 64 KiB (its section 5.15, the owner's pick of 2026-12-21). So the whole `user.message` fits in 64 KiB.
11. **Old line numbers join `DiffLine`.** A note on a removed line needs one. The other screens can ignore the field.
12. **A marked target flashes for 2s after a click on its note.** T3 Code scrolls to a cited source. The time can change with no other effect.

## 7. Decided by the owner

The owner decided these five choices on 2026-12-21, after a review that opened each source again. Each one changes a wire, a stored format or a security boundary. "Who does this" names the products that do each option.

### 7.1 Where notes live on the wire

Decided: a `notes` list on the draft and on `user.message`.

| | Option | The data | Who does this |
|---|---|---|---|
| **Decided** | **A `notes` list on the draft and on `user.message`** | Typed fields, checked by the schema. Attachments already have their own field (thread protocol 5.9). The protocol spec names a `notes` field (5.2). A new kind of target fits as a new `on.kind`. An unknown anchor kind is kept (rule 3) | The owner's page layer (a notes list, text made at read time). [GitHub reviews](https://docs.github.com/en/rest/pulls/reviews#create-a-review-for-a-pull-request) (one `body` plus a `comments` list). [W3C Web Annotation](https://www.w3.org/TR/annotation-model/) and Hypothesis (each note a record with a body and a target) |
| Not taken | The notes as tags inside the text of the message | No schema change. But the text is the log for good, and an app cannot read the notes back to show them | T3 Code before its context records: it keeps a 439-line parser to read old logs. [Vibe Kanban](https://github.com/BloopAI/vibe-kanban/blob/main/packages/web-core/src/shared/hooks/ReviewProvider.tsx) (a "Review Comments" Markdown block in the message) |
| Not taken | One general `context` list for notes, files and thread links | One list for all kinds. But attachments have a field and thread links stay in the text (thread tools 7.5). A second path for each would follow | [T3 Code now](https://github.com/pingdotgg/t3code/blob/main/packages/contracts/src/composerContext.ts) (11 kinds) |

### 7.2 What a note keeps of its target

Decided: the anchor, plus a capped copy of the selected part.

| | Option | The data | Who does this |
|---|---|---|---|
| **Decided** | **The anchor, plus a capped copy of the selected part** | A diff and a page change after the note. The log never changes. A hub copy may lack the target. The copy keeps the note readable in each case (rule 1) | [T3 Code](https://github.com/pingdotgg/t3code/blob/main/packages/contracts/src/assistantCitations.ts) (offsets plus a quote up to 8,000, 32 characters each side, diff copy up to 32,000). The owner's page layer (quote up to 500, element text up to 120). [Hypothesis](https://web.hypothes.is/blog/fuzzy-anchoring/) (a range, a position and a quote with 32 characters each side). [GitHub](https://docs.github.com/en/rest/pulls/comments) (`commit_id` plus `diff_hunk`). [Vibe Kanban](https://github.com/BloopAI/vibe-kanban/blob/main/packages/web-core/src/shared/hooks/useReview.ts) (line plus `codeLine`). [Cursor Design Mode](https://cursor.com/docs/agent/design-mode) (selector plus the first 200 characters) |
| Not taken | The anchor only | Smaller entries. A note on a changed page or a later diff then points at the wrong part, and the agent gets no selected text. The W3C standard calls a text position alone "very brittle" | T3 Code for a whole answer (id and opening only) |
| Not taken | The copy only | The agent gets the text, but the bubble cannot scroll to the target, and the agent gets no file or line | [Zed](https://zed.dev/docs/ai/agent-panel) "add selection to thread" (its docs do not say what the thread stores) |

### 7.3 Does the text mark where each note goes

Decided: no marker. The notes are a list after the text. Each chip and each note in the bubble shows its number (section 5.7).

| | Option | The data | Who does this |
|---|---|---|---|
| **Decided** | **No. The notes are a list after the text** | Each note holds its own comment. A marker would be a text format in the log for good. The phone composer is a plain text field (decision 0013, item 5) | [Claude Code desktop](https://code.claude.com/docs/en/desktop) (all comments at once). The owner's page layer. GitHub (comments plus a summary body). [Codex app](https://learn.chatgpt.com/docs/code-review?surface=app). [Cursor Design Mode](https://cursor.com/docs/agent/design-mode) (numbered pins, one send). [Warp](https://docs.warp.dev/code/code-review/). [Vibe Kanban](https://vibekanban.com/docs/workspaces/changes) |
| Not taken | A token at the cursor in the text, shown as a chip | The owner can write "fix [note 1] like [note 2]". The token form stays in each log, and each reader must parse it | [T3 Code](https://github.com/pingdotgg/t3code/blob/main/docs/user/composer.md) (context chips in the text). Thread references here (thread tools 7.5) |
| Not taken | Ordered parts: the message is a list of text parts and note parts | A place with no token to parse. But `text` changes on every message, for a need that no review product shows | No review product checked. The form is common one layer down: Agent Client Protocol prompts and the Claude Messages API content blocks |

### 7.4 How the page layer reaches a part of a page

This is a security boundary. Today an agent page renders with no scripts at all (section 2.1).

Decided: the page layer runs inside the page frame, with `allow-scripts` and no `allow-same-origin`. Section 5.5 holds the three notes of the frame boundary: a nonce policy, no page scripts, and no send from the frame.

| | Option | The data | Who does this |
|---|---|---|---|
| **Decided** | **The page layer runs inside the page frame. The frame gets `allow-scripts` and still no `allow-same-origin`. The app adds the layer as a build file with a nonce. It talks only by `postMessage`** | The frame keeps an opaque origin, so no script in it has storage, cookies or a path to the app. The [CSP standard](https://www.w3.org/TR/CSP3/#csp-list) says an inherited policy keeps a "self-origin" for an opaque-origin document, so the layer file should load. No browser was tested: the page issue proves it first, in Chromium and in WebKit | The owner's page layer (`allow-scripts`, layer inside, `postMessage`). T3 Code HTML renders (`allow-scripts`, no `allow-same-origin`, [its docs](https://github.com/pingdotgg/t3code/blob/main/docs/user/html-renders.md)) |
| Not taken | Serve the page from a second origin that the host controls, with its own CSP headers | Suits pages that need storage or their own network rules. Each self-hosted install then needs a second hostname. A move to it makes sense only if this app hosts MCP Apps | The [MCP Apps standard](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/draft/apps.mdx) ("The Host and the iframe MUST have different origins"). T3 Code renders MCP Apps under it |
| Not taken | Clean the page and render it in a shadow root of the app | No frame. But the page's CSS can cover the app (a fixed element), and a cleaner is one more security part to keep | Not seen in the products checked |
| Not taken | No notes inside a page. A note takes the whole page | No new script in a frame. Decision 0013 item 4 asks for a part of a page | T3 Code for its HTML renders (no part notes) |

### 7.5 How a diff note names its lines

Decided: the file path and a line range, with a side for each end of the range, plus the source of the diff. Section 5.4 holds the optional `startSide`, the path of a renamed file, and the note on a whole file.

| | Option | The data | Who does this |
|---|---|---|---|
| **Decided** | **The file path and a line range, with a side for each end, plus the source of the diff** | Each number is a true line of its file, so the agent can open it there. The numbers do not change when the view goes from unified to split. It needs old line numbers in `DiffLine` (section 5.4) | [GitHub](https://docs.github.com/en/rest/pulls/comments#create-a-review-comment-for-a-pull-request) (`path`, `start_line` with `start_side`, `line` with `side`, `commit_id`). [GitLab](https://docs.gitlab.com/api/discussions/) (`line_range` with a `start` and an `end`, each with a `type` of old or new) |
| Not taken | The file path, one side and a line range | Simpler. But a range from a removed line to an added line stores a start number that is not a line of that file, and the log keeps it for good | [Gerrit](https://gerrit-review.googlesource.com/Documentation/rest-api-changes.html#comment-input) (one `side`, a `line` or a `range`). [Vibe Kanban](https://github.com/BloopAI/vibe-kanban/blob/main/packages/web-core/src/shared/hooks/useReview.ts) (one line and one side) |
| Not taken | The row numbers of the diff view, with a section id | No old line numbers needed. But the rows change with the view, and the agent gets no line in the file | [T3 Code](https://github.com/pingdotgg/t3code/blob/main/packages/contracts/src/composerContext.ts) (`sectionId`, `startIndex`, `endIndex`). GitHub's old `position`, now closing down |

Claude Code desktop, the Codex app, Conductor and Warp take a note on a line of a diff too. They publish no record shape.

## 8. Waves

The waves below follow the decisions of section 7. The 8 issue files are in `issues/`, one pull request each, in this order:

| Wave | Issues |
|---|---|
| 1 | The note schema and the queue copy. The prompt text and the driver |
| 2 | Text notes, the popover and the tray. Diff notes with old line numbers |
| 3 | The page frame boundary and its policy test first. Then the page layer, the Pick switch and the page anchor. The bubble and the click to the target |

Wave 3 waits for the runner to serve attachments (runner issue 08), so a page can show at all.

## 9. Done when

1. Each item of section 1 passes in a test against the fake driver.
2. A test sends a message with one note of each kind, kills the runner, and reads the same notes back from the log after the restart.
3. A test reads a log with an anchor kind of `"shape"`, and the bubble shows the note text and its copy.
4. A browser test in Chromium (in CI, with a one-time WebKit proof, notes issue 06) shows that the page layer runs, and that an inline script of an agent page, a script file of the app origin with no nonce, and a read of `parent.document` all fail.
5. A test posts a send request from a page frame. The note goes to the tray, and no message is sent.
6. A test sends a note whose comment holds `</note>`, and the agent text holds it escaped.
7. `bun preflight` passes.

## 10. Out of scope

- The full-screen review of changes: a spec of its own. It reads this spec, and its notes use the `diff` anchor with a `commit` source.
- The renderer of diagrams in a message (a library choice). Section 5.5 gives the anchor that its notes will use.
- The serving of attachments to a screen: the runner (issue 08).
- A copy of page bytes on the hub: the hub copy spec.
- Notes on another thread. A reference to a thread does that (thread tools 5.10).
- A reply thread on a note, and a state (open, done) for each note.
- The images and files of the Codex and ACP drivers: the drivers spec. Notes need only text.
