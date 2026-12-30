# Spec: diagrams and images in replies

Status: planned on 2026-12-30. The diagrams ([issue 01](issues/01-mermaid-diagrams.md)) were built on 2026-12-30, in PR 1239. The images that an agent attaches ([issue 02](issues/02-local-images-plan.md)) were built the same day, in PR 1236. It follows the [review screen](../review-screen/spec.md) build, and the same rule of the owner of 2026-12-30 holds: a reversible choice is taken with its reason, and a choice that is costly to undo waits for the owner.

Each task has its own file in [issues/](issues/).

## 1. Objective

1. A Mermaid block in a reply shows as a diagram, on each device, with the same renderer.
2. The rule of the page stays: **the page loads nothing from the text of an agent.** A remote image still shows as its text.
3. A local image shows when the agent attaches it with a tool, and only then (section 4.2).

## 2. Facts

| Fact | Where |
|---|---|
| A Mermaid block shows as code. An image shows as "Image: alt". The comment says: "The text comes from an agent, so the page loads nothing from it" | `web/src/components/ai/markdown.tsx`, lines 26 to 40 |
| The owner fixed "diagrams and HTML in the thread" before the product picks, and "the same diagram renderer on each device" is on the list of what the first build keeps | `docs/decisions/0013-product-scope.md` |
| No file of this repository holds a Mermaid block. An earlier text of this spec said that decision 0013 does, and that was wrong. So the tests use diagrams of their own | `docs/` |
| A note can name a diagram: the `page` anchor takes `{ seq, block }`, the number of the fenced block in the text of an entry. "The diagram renderer is out of scope" there | [Notes spec](../notes/spec.md), section 5.5 |
| The page frame of an agent page has the sandbox `allow-scripts` and no `allow-same-origin`, so it has an opaque origin. A nonce lets only the page layer of the app run. The scripts of the agent's page do not run | `web/src/components/notes/page-frame.tsx`, `page-document.ts` |
| A streaming code block is cut in chunks of 50 lines, so a long block costs little for each delta | `web/src/components/ai/markdown.tsx` |
| Before this build the app had no Mermaid package | `package.json` |
| Mermaid is 13.0.0 on npm, changed on 2026-12-16 | `npm view mermaid`, read on 2026-12-30 |

Read on 2026-12-30:

| Source | What it says |
|---|---|
| [Mermaid: usage](https://mermaid.js.org/config/usage.html) | `securityLevel`: `strict` (the default) gives an inert SVG and lets `http:`, `https:` and `mailto:` links through. `stricter` lets only relative links through and "blocks external URLs". `loose` turns click callbacks on. `render()` and `parse()` throw on bad text, and `parse(text, { suppressErrors: true })` returns false. The diagrams load on demand |
| [Mermaid: security](https://mermaid.js.org/community/security.html) | The text of a diagram is not trusted. The output of version 13 is "safe to insert into a page without a sanitizer". "Only securityLevel: 'stricter' refuses external URLs." The `limits` config "is not a security boundary", and the page advises a worker with a time limit |
| [Streamdown: Mermaid](https://streamdown.ai/docs/mermaid) | Its plugin `@streamdown/mermaid` draws with `securityLevel: "strict"`. A block that is not complete shows as code until it is complete |
| [Streamdown: security](https://streamdown.ai/docs/security) | By default it lets each image address through (`allowedImagePrefixes: ["*"]`). An image outside the allowed list is not drawn, so the browser never asks for it |

No page read gives the size of Mermaid in a bundle. The build measured it: 2,619 KB, 900 KB with gzip, 708 KB with Brotli.

Measured in Chromium on 2026-12-30, on a 12-core Linux machine:

| Question | Result |
|---|---|
| Does a busy sandboxed frame block the app? | Yes: 3s of a 3s loop. So a time limit cannot end a renderer in the frame |
| Does a busy worker block the app? | No. With a diagram that never ends, the longest stop of the page was 73ms, and the error line came 2.2s after the code |
| Does Mermaid 13 draw in a worker? | Yes. It needs no page, and measures text with an `OffscreenCanvas` |
| What policy does a worker have? | The one in the answer that carries its script, not the one of the page |
| What does the largest drawing cost? | 1000 edges on 50 nodes: drawn in 0.4s, and no frame of the page takes 40ms or more |
| Does a frame with a policy stop each request? | It stops the request, but not the lookup of the name. A nested `<iframe src>`, a `dns-prefetch` link and a `preconnect` link each made Chromium look up the host |
| Does an SVG in an `<img>` do the same? | No. It made no lookup for the three (read from the network log of Chromium, with a host in the page that did show) |
| How long is a drawing blank when it mounts again? | In a frame: 33 to 100ms, at the end of a text, on a return to the thread and after a long jump. In an `<img>` whose file is in memory: no frame |

## 3. The design

### 3.1 Mermaid diagrams

- A fenced block with the language `mermaid` draws as a diagram when its fence is closed. While it streams, it shows as code, as today.
- **Where it draws.** In a worker of its own, because a busy frame blocks the app and a worker does not. The worker is one script file. The door and the shell give that file the policy `default-src 'none'`, so it can ask for nothing.
- **Where it shows.** In an `<img>` with a `blob:` address. The browser runs no script in an SVG image, loads no other file for it, and looks up no name. A fault of the renderer cannot reach the app or the network. The address has the origin of the app, so nothing links to it, and the image takes no press.
- **No blank box.** Each drawing in memory has one address and one loaded image, so a diagram that mounts again shows in the same frame. The memory holds 100 drawings and 8,000,000 characters at most. An address ends when its drawing left the memory and no diagram shows it.
- **How it draws.** Mermaid with `securityLevel: "stricter"`, `startOnLoad: false`, and a time limit of 2s for one diagram. At the limit the app ends the worker, and the next diagram gets a new one. The app does not remember a time-out, so the next time that the text mounts, the diagram gets another try. One worker draws one diagram at a time.
- **What the app trusts.** Nothing in the answer of the worker. It takes an answer only from the worker that runs now and for the diagram that it asked for. A size must be a number from 1 to 20,000px. A second answer is dropped.
- **Limits.** 50,000 characters of code, 1000 edges, 1000 nodes and 1,000,000 characters of SVG. Over one of them the code stays, with "This diagram is too large to draw, so it shows as text."
- **When it loads.** The worker starts when the first closed Mermaid block comes near the view, and ends after 30s with no work. A thread with no diagram loads none of it. The service worker does not save the file, so with no connection a new diagram stays code. A diagram that is drawn keeps its image when it is far from the view, so a jump to it shows it at once.
- **No shift.** The code block stays until the diagram is drawn and measured. Then the box changes once to the height of the diagram. A diagram that was drawn before keeps its height in memory for the session, so a return to the thread does not shift. A diagram above the view that changes its box moves the scroll place by the same amount, so the text in the view stays.
- **A diagram that does not parse** stays as code, with one quiet line under it: "This diagram has an error, so it shows as text."
- **Controls.** "Show code" and "Copy code" in the head of the box, as the code blocks have. A copy of text across a diagram has its Mermaid code. A screen reader hears the kind of the drawing and its title ("Gantt chart: Release"). No download and no full screen in this build. A diagram that is too wide shrinks to 80% at most, and then it scrolls in its box. Text of 14px then stays at 11px or more. The dates of a Gantt chart have a fixed 10px in Mermaid, so the worker sets them to 14px and drops a date that has no room. The keyboard can scroll it.
- **Themes.** The diagram takes the tokens of the app in light and dark, and draws again when the theme changes. Until the new drawing is there, the box keeps its size and shows no drawing of the other theme.
- **Motion** (`emil-design-eng`): the swap of code for the diagram is an `opacity` change of 150ms with no move. With reduced motion it is the same. Nothing else animates.
- **Notes on a diagram** are a later step. The anchor exists, so it adds no stored shape. A note on the text around a diagram leaves the drawing and its head clean.
- **Every Markdown text of the app** draws them: a reply, a plan, a child chat and a Markdown file.
- **The phone and the desktop** use the same code, so the renderer is the same on each device.

### 3.2 Images

- **A remote image stays text.** No change.
- **A local image** shows only when the agent attaches it with the tool `chat.show` (option (b) of section 4.2, [issue 02](issues/02-local-images-plan.md)). No text of a reply becomes a file read.

**Other products** (their own pages, read on 2026-12-30). Each one has a separate step that sends a file:

| Product | How an image of the agent shows | What the page says about guards |
|---|---|---|
| [Claude Code](https://code.claude.com/docs/en/tools-reference.md) | The tool `SendUserFile` delivers a file with an optional caption | Nothing on paths, types or sizes |
| [Devin](https://docs.devin.ai/work-with-devin/testing-and-recordings.md) | A recording is attached to a message of the session | Nothing |
| [OpenClaw](https://docs.openclaw.ai/tools/media-overview.md) | A media path with a caption. It also takes image syntax in a reply, which our rule forbids | Reads only the root of the session and its media store |

**The parts.**

- **Tool.** `chat.show` exists for each driver. It wrote an entry that no view read. Now it takes images only, and its text says when to use it: the owner asked to see something, or a picture is the answer.
- **Allowed places.** The folder of the thread, its folder of copies, and the temp folders. Agents save screenshots in a temp folder: Claude Code gives its agent one, and [Codex](https://developers.openai.com/codex/agent-approvals-security.md) counts `/tmp` as part of the workspace.
- **Entry.** `chat.show` gets an optional `width` and `height`. An older app ignores them. An entry with no size gets a place of a fixed size.
- **Door.** No change. `GET /v1/attachments/:id` needs a paired device, and sends the type of the content, `nosniff` and a policy with no script.
- **View.** The image stands after the last text before the call, outside the fold. Its place comes from its size, at most 224px tall, so nothing moves when the bytes come. Under it is the caption or the file name. A press opens the full view of the attachments, with the caption as its title. A caption shows in full, and a file name ends after four lines. The image keeps at least half of the view, which scrolls when the caption needs more. There, a quiet checkerboard is behind an image with no background. A file that is gone shows "Image not available".

**The threats.**

| Threat | Guard |
|---|---|
| A symbolic link, `..` or an absolute path out of the allowed places | The real path is checked, and the open follows no link |
| A hard link to a file of another place | A file with more than one link is refused |
| A path that changes after the check | One open. The checks and the read use that handle, and the kernel path of the open file must be in an allowed place |
| A folder, a device, or a pipe with no end | Only a plain file, opened without a wait |
| A file of another user in the temp folder, or the store of the runner in it | Refused |
| A secret file named by mistake | The first bytes must be an image before the runner reads or stores more |
| SVG or HTML, which can hold a script | Refused by content, whatever the name says |
| An image header with other content after it | The runner walks the format to its end. A cut image is refused, and bytes after the end are not copied |
| A damaged image, which a browser shows blank or with wrong pixels | The runner checks the checksum of the size, the palette and the pixels of a PNG, and the agent reads "Save it again". Damage in a JPEG, GIF or WebP is not found |
| Few bytes with very many pixels | At most 50 million pixels, read from the header |
| An animation of very many empty frames, or a file of very many empty blocks, which holds up the runner | At most 3,000 frames, and 50,000 blocks in all: the chunks of a PNG or WebP, the segments of a JPEG, the frames and extensions of a GIF |
| A large file, or many | 10 MiB for an image, 20 images for a turn, 100 MiB for a thread |
| Copies that stay on the disk | A delete of the thread frees them, and the next sweep removes them |

**What the guards do not stop.** An agent that wants to leak a file can put its bytes in the pixels of a real image. It can read the file already, and only a paired device of the owner sees the image. The runner does not decode the pixels, so an image with the right blocks and bad pixels gets a copy, and shows as "Image not available".

## 4. Decisions

### 4.1 Reversible, taken

| # | Pick | Options that lost | Reason |
|---|---|---|---|
| 1 | Draw in a worker with no network, and show the SVG as an image | Draw in the page of the app with Mermaid's own guard. Draw in a sandboxed frame. Show the SVG in a sandboxed frame | The rule of the page then rests on the browser, not on one library. A busy frame blocks the app, so no limit could end it. A frame that only shows the SVG is blank for some frames after each mount, and it lets a name lookup through |
| 2 | Mermaid, by its own package | `@streamdown/mermaid` | The Markdown view replaces the elements of streamdown on purpose, and the plugin draws in the page |
| 3 | `stricter` | `strict` | Only `stricter` refuses external addresses. A link in a diagram is not needed |
| 4 | Draw when the fence closes | Draw while it streams | A half diagram fails to parse. Streamdown shows code until the block is complete |
| 5 | One worker file with a policy of its own | The parts that Mermaid loads on demand | Parts need a policy that lets scripts load. One file needs none, and the first diagram makes one request |
| 6 | The colors of the app on Mermaid's `base` theme | The themes of Mermaid | They have their own look, in loud colors |
| 7 | No download, no full screen, no pan and zoom | The controls of streamdown | Not needed to read a diagram. They can come later |

### 4.2 Costly to undo, decided by the owner

**Decided on 2026-12-30: option (b).** An image shows only when the agent attaches it with a tool. An image that a reply only names stays text, and a remote image stays blocked.

**Local images in replies.** A reply can name an image file of the thread's folder. To show it, the runner must serve the bytes of a file of the Mac to the page, and through the door to the phone.

| Option | What it gives | What it costs |
|---|---|---|
| (a) **Keep text for each image** | Nothing can leak. No new path | The owner opens a screenshot of the agent in an editor |
| (b) **Serve an image only when the agent attaches it with a tool** | The agent says which file. The runner copies it to the attachments of the thread, with a size limit and a type check. The path of the attachments exists already | A tool of the thread tools, and the agent must use it. An image that the reply only names stays text |
| (c) **Serve each image path of a reply that is inside the folder of the thread** | It works with plain Markdown | A new read path that turns agent text into file reads. It needs a check of the real path (links), of the type by content, of the size, and no SVG. It is a security boundary, and each client keeps it for good |

The planner's pick: **(b)**. The agent names the file by a tool call that the owner can see, so no text of a reply becomes a file read, and the attachments of a thread already have a path, a limit and a place in the saved copy. No data backs the pick: no product page read says how it guards a local image.

Another thread of this week builds chips and a full view for the attachments of a message. The plan of issue 02 must read it first, so the two do not build the same view twice.

## 5. The tickets

| Issue | What it builds | Depends on |
|---|---|---|
| [01](issues/01-mermaid-diagrams.md) | Mermaid diagrams in replies | The review screen build is merged |
| [02](issues/02-local-images-plan.md) | Local images that the agent attaches with a tool | A read of the attachment work of that week |

The two can run in parallel.

## 6. Done when

1. A flowchart, a sequence, a state, an entity, a class, a Gantt, a pie, a git and a mind map diagram, pasted in a reply of the fake source, show as diagrams in light and dark, at 1440px and 390px.
2. A diagram whose text names a remote image or a remote link makes no request. A browser check of the network proves it.
3. A thread with no diagram loads no Mermaid code. The pull request gives the size of the new chunk.
4. No part of the thread moves, except the one change of the box of a diagram.
5. `bun preflight` and `bun run test:desktop` pass.

## 7. Out of scope

- Remote images. Math. Charts that draw with a script of the agent.
- Notes on a part of a diagram.
- Download, full screen, pan and zoom.
