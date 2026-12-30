# The agent shows a file: `chat.show` on the runner

Status: built in PR 573. Changed on 2026-12-30: images only, and the temp folder too ([images in replies](../../reply-media/issues/02-local-images-plan.md)). The `.html` page below is no longer a file that this tool takes.

Wave 7. Spec: [the runner](../spec.md), section 5.10, and the reversible picks of the second round (item 4). Tools: [tools for threads](../../thread-tools/spec.md), sections 5.2 and 5.3. Notes: [notes on any output](../../notes/spec.md), section 5.5.

## What

1. A third tool server path, `/mcp/chat`, with one tool `show`. Add `chat` to `TOOL_SERVERS` in `runner/tools/tool.ts`. The tool name is `mcp__chat__show`, as on the host (`platform/tools/chat.ts`).
2. The Claude driver gives the session the URL of `/mcp/chat` with the other two, and adds `mcp__chat__*` to `allowedTools`.
3. The input is `{path, caption?}`. The tool resolves the path with `realpath`. The real path must be inside the folder of the place of the thread, or inside `threads/<thread>/files` (issue 10). Otherwise the tool returns "The file is outside the folder of this thread." and stores nothing.
4. The tool stores the file with `put` of issue 09, with its limits, and the base name of the file as the name. A file over a limit returns the reason to the model and stores nothing.
5. The tool writes a `chat.show` event (`chatShowEventSchema`) with the reference and the caption, at the tool use of the call, as the host does. The thread host holds the file for the thread (`hold`), in the same step as the event. The model gets one line back: "Shown to the owner: <name>".
6. The token and the gate of a live turn of the tools spec hold (its section 5.3). A call with no token gets no answer of the tool. A call whose thread has no turn that runs gets none either.

## Why

The notes spec needs an agent page: an `.html` attachment that the agent made (notes spec, section 5.5). On the host, `chat.show` makes one. With this issue, a page exists on a Mac too, so notes issue 07 has a page to show there.

## Acceptance check

- A call with a path inside the folder of the place stores the file and writes one `chat.show` event with its reference and caption.
- A call with `../` out of the folder returns "The file is outside the folder of this thread." and stores nothing. A call with a link inside the folder that points out of it does the same.
- A call from a thread with no turn that runs is refused by the gate of the tools spec.
- The read of the stored id (`GET /v1/attachments/:id`) gives the bytes of the file.
- `bun preflight` passes.

## Tests

1. "the agent shows a file from outside its folder through a link"
2. "a shown file is removed by the sweep while the thread still names it"

## Files

New: `runner/tools/chat.ts`. Changed: `runner/tools/tool.ts`, `runner/tools/index.ts`, `runner/mcp/server.ts`, `runner/drivers/claude/driver.ts`, `runner/thread/host.ts`.

## Dependencies

Inside this spec: issue 09 (the store and `put`). Issue 10 for the `files` folder as the second allowed folder. If issue 10 lands later, the tool allows only the folder of the place until then.

Across specs: tools issue 02 (the tool server and the thread token, built in PR 507). Notes issue 07 shows the page that this tool makes.
