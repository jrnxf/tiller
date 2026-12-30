# Local images that the agent attaches

Status: built on 2026-12-30, in PR 1236. The owner decided the design on 2026-12-30: option (b) of section 4.2. The design and its threat list are in section 3.2.

Spec: [diagrams and images in replies](../spec.md), section 4.2. Depends on: nothing.

## What

1. Read how the attachments of a thread work today: the upload path, the read path, the limits, the saved copy of the phone, and the thread that builds chips and a full view for attachments this week.
2. Read how three products show an image that an agent made, from their own pages, with links.
3. Write the design as one section of the spec: what option (b) needs in the runner, the protocol, the door and the page, and its threat list (a link that leaves the folder, an SVG with a script, a huge file, a file with a secret that the agent names by mistake).
4. Build it: a tool of the thread tools copies the file to the attachments of the thread, with a size limit and a type check by content, and no SVG. The reply shows the image where the agent attached it.

## Changes after the review of PR 1236

1. An animation has at most 3,000 frames: one minute at 50 frames a second, the fastest that a GIF plays in a browser. The longest of 51 animations of well-known project pages had 600 frames, and the median 111 (measured on 2026-12-30). X takes [at most 350](https://docs.x.com/x-api/media/quickstart/best-practices), which would refuse 5 of those 51. An image of each type has at most 50,000 blocks in all too, because empty ones hold up the runner as long as frames do: 10 MiB of empty segments in a JPEG took 0.5s. A block is a chunk of a PNG or WebP, a segment of a JPEG, or a frame or an extension of a GIF.
2. On macOS the runner also checks the kernel path of the open file, as on Linux. It uses the call that the copies of attachments use (`runner/attachments/copy-at.ts`). The tests of the chat tools, of the whole images and of the copies passed on macOS 26.6.2 (Apple silicon, Bun 1.4.5), 34 of 34. There, the path of the open file was equal to `realpath` for links, letter case, NFC and NFD names, emoji, and paths up to 1,016 bytes. External and network volumes had no test.
3. In the full view, a checkerboard in two middle greys is behind an image with no background. White only for the images of `chat.show` lost: the agent can show a logo with white lines, and it stays blank on white. It shows only after the image is decoded, so it does not flash before a large photo. The image in the reply keeps its white background.
4. The full view uses the caption as its title and as the text for a screen reader. The download keeps the file name. A caption shows in full, on a phone too, because the runner stops it at 200 characters. A file name ends after four lines. The bar has the height of the longest title of the images, so a step moves nothing. The image keeps at least half of the view, so at a zoom of 200% the view scrolls, and a step starts at its top. With no such limit, a long caption left an image 2px tall in a window of 390 by 844 at 200%.
5. The runner refuses a PNG with a wrong checksum in its size, palette or pixel data (IHDR, PLTE, IDAT), so the agent saves it again and no view gets the file. Chromium 161 gave no error for a wrong byte in the pixel data, and drew a blank or wrong image in 10 of 10 cases. It drew a PNG with a wrong checksum in IEND, gAMA or tEXt with no fault, so the runner does not check those. The check of 10 MiB took about 1ms in one chunk. In 50,000 chunks it took a median of 14ms and at most 21ms, and on a busy machine a median of 25 to 34ms and at most 46ms. A second decode of each image in the page lost: it is much code for a rare case, and the image in the reply stays blank.

   These cases stay open: a PNG with a good checksum and bad image data, a damaged later frame of an animated PNG, a damaged JPEG, GIF or WebP, and an attachment of the owner, which this check does not read.

## Why

A local image needs a new way for agent output to read a file of the Mac. The owner keeps the rule of the page: no text of a reply becomes a file read. A tool call is a step that the owner can see.

## Acceptance check

- An image that the agent attaches shows in the reply, on the app of the computer and through the door.
- A Markdown image with a local path or a remote address still shows as text.
- A link that leaves the allowed place, an SVG, a wrong type and a file that is too large are refused, and the agent reads why.
- `bun preflight` passes.

## Tests

The refusals above, in the runner.

## Files

`runner/tools/chat.ts`, `runner/attachments/whole-image.ts`, `chat/client/thread-turns.ts`, `web/src/components/thread/thread-files.tsx` and `thread-turn.tsx`.
