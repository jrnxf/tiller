# Mermaid diagrams in replies

Status: built on 2026-12-30 (pull request 1239).

Spec: [diagrams and images in replies](../spec.md), sections 3.1 and 6. Depends on: the review screen build is merged, so that its workers are free.

## What

1. Add `mermaid` at the version that is 7 days old or more at the time of the build (the package check has that rule).
2. A closed fenced block with the language `mermaid` draws as a diagram. A worker makes the SVG, and an `<img>` shows it. The policy of the worker file is `default-src 'none'`.
3. `securityLevel: "stricter"`, and a 2s limit for one diagram. The app ends the worker at the limit.
4. The Mermaid code and the code of the worker are one file with no import on demand (13.0.0: 2,619 KB, 900 KB with gzip, 708 KB with Brotli). It loads when the first closed Mermaid block comes near the view.
5. The box rules of spec section 3.1: no shift but one, the error line, "Show code" and "Copy code", light and dark.
6. Use the `emil-design-eng` skill for the swap and the controls.

## Why

The owner fixed "diagrams in the thread" in decision 0013, and the replies about this repository's own specs hold Mermaid blocks.

## What changed from the plan

The plan put the renderer in the frame, with a nonce and a size message. A frame that never stops blocks the app for as long as it runs (3s of 3s measured in Chromium), so the 2s limit could not work there. The renderer is now in a worker, which the app can end.

A first build showed the SVG in a frame with an empty sandbox. The review found two faults: the frame was blank for 33 to 100ms after each mount, and Chromium looked up the host names in a hostile drawing. An `<img>` has neither, so the frame is gone.

## Acceptance check

- "**The page loads nothing from the text of an agent.**" A diagram that names `https://example.com/x.png` and a link to `https://example.com` makes no request.
- A block that streams shows as code and does not flicker between code and diagram.
- A diagram with an error shows as code with the error line.
- The chunk size is in the pull request, and a thread with no diagram does not load it.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. Browser, scored first: "a diagram in a reply asks a remote server for a file". It guards a security rule that no lower level can prove. Under 60, do not add it. Its raw SVG goes into an image on a page with no policy. It cannot see a name lookup: that check needs the network log of a full Chromium with a profile, and it ran by hand.
2. Unit: "a Mermaid block that is still streaming draws a broken diagram" (the split of open and closed fences).

## Browsers checked

- Chromium: all checks in this file.
- WebKit 27.2 on Linux: the reviewer ran it, and the diagrams draw. It is not Safari on a Mac or a phone, which no check covers.

## Open

- The worker can write the Cache Storage of the app, because it has the same origin. A policy cannot stop that. A worker of another origin could, and it is left for later.
- A copy across a diagram puts the Mermaid code in the plain text. The rich text has the code too, but with the styles that hide it, so an editor that keeps those styles can hide it.

## Files

New: `web/src/components/diagram/` and `e2e/diagram.spec.ts`. Changed: `web/src/components/ai/markdown.tsx`, `web/src/router.tsx`, the headers of the door (`runner/server/door-page.ts`) and of the shell (`desktop/main/scheme.ts`), and the build (`web/page-files.ts`, `web/vite.config.ts`).

`markdown.tsx` holds measured streaming work (the 50-line chunks). Do not change that path: a closed Mermaid block is the only new case.
