# Mermaid diagrams in replies

Status: not built.

Spec: [diagrams and images in replies](../spec.md), sections 3.1 and 6. Depends on: the review screen build is merged, so that its workers are free.

## What

1. Add `mermaid` at the version that is 7 days old or more at the time of the build (the package check has that rule).
2. A closed fenced block with the language `mermaid` draws as a diagram, in a frame with the sandbox `AGENT_FRAME_SANDBOX` and a content policy with no network (`default-src 'none'`, `script-src` with a nonce, `style-src 'unsafe-inline'`). The frame inherits `script-src 'self'` of the app, so the renderer is a script file on the app origin with the nonce, as `page-layer.js` is. Inline code does not run.
3. `securityLevel: "stricter"`, a 2s limit for one diagram, and a size message from the frame to the app.
4. The Mermaid code is one file with no import on demand, such as `dist/mermaid.min.js` (13.0.0: 2.66 MB, 938 KB with gzip), plus a small script that draws and sends the size. It loads when the first closed Mermaid block comes near the view.
5. The box rules of spec section 3.1: no shift but one, the error line, "Show code" and "Copy code", light and dark.
6. Use the `emil-design-eng` skill for the swap and the controls.

## Why

The owner fixed "diagrams in the thread" in decision 0013, and the replies about this repository's own specs hold Mermaid blocks.

## Acceptance check

- "**The page loads nothing from the text of an agent.**" A diagram that names `https://example.com/x.png` and a link to `https://example.com` makes no request.
- A block that streams shows as code and does not flicker between code and diagram.
- A diagram with an error shows as code with the error line.
- The chunk size is in the pull request, and a thread with no diagram does not load it.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. Browser, scored first: "a diagram in a reply asks a remote server for a file". It guards a security rule that no lower level can prove. Under 60, do not add it, and prove the content policy of the frame document in a unit test.
2. Unit: "a Mermaid block that is still streaming draws a broken diagram" (the split of open and closed fences).

## Files

New: `web/src/components/ai/diagram.tsx`, a frame document beside `web/src/components/notes/page-document.ts`. Changed: `web/src/components/ai/markdown.tsx`, `package.json`, `bun.lock`.

`markdown.tsx` holds measured streaming work (the 50-line chunks). Do not change that path: a closed Mermaid block is the only new case.
