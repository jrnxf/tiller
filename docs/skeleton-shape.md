# Check the shape of a skeleton

A skeleton must take the shape of the page that loads after it, so nothing moves at the swap. `e2e/shape.ts` checks the new thread page of a thread source, on a phone, with a plain file server. It holds the data of the page for 3s, so the skeleton shows. It opens the page twice: a first visit with an empty browser store, and a repeat visit that reads what the first one saved.

The check measures a production build, so React runs each effect once, as for a user. A dev build runs each effect twice (`<StrictMode>`), so it can show a move that no user sees, or hide one. The build differs from the one that ships in one value: `import.meta.env.DEV` is `true`, because the app loads the fake thread source only then. It goes to `build/web-shape`, not to `web/dist`, because the package check fails on a build with the fake source.

`--trusted` makes the browser trust every folder, so the page shows no trust row. `--long` gives the fake repositories long names.

```sh
bun run shape                          # 195x700
bun run shape --width 390
bun run shape --trusted                # no trust row
bun run shape --long                   # long repository names
```

It writes to `replays/shape-new-thread-<width>-<time>/`:

- `report.md`: the top and the height of each part, in the skeleton and after load, for each visit. The parts are the header, the row of the machines, the repository label, the chips, the trust row and the composer.
- `<visit>-skeleton.png` and `<visit>-loaded.png` for each visit.
- `shape.json`: each frame where a part moved.

The check samples the parts after each paint (in a user-blocking task that a `requestAnimationFrame` callback posts, so it runs before a render of React that was not painted), from the first frame where the screen (`[data-screen]`) exists to 1.5s after load. After the first sample, a frame with no screen is a frame with no parts, so a blank flash counts as a move on every visit, also in the skeleton. A screen that goes and does not come back for 2s exits 1, also in the skeleton, and the report marks the visit "screen went at <t>ms". The command exits 1 when a part has another height or top after load, or when a part moves between any two frames: in the skeleton, at the swap, or after load. A move that ends in the shape of the skeleton counts too, such as a part that moves for 150ms after load and comes back, fast or slow. The report lists each move between two frames with the page time of the later frame, and the command prints the counted ones. A part that shows or goes between two frames counts as a move. Each part in each frame pair counts once, so a move of three parts counts three times, and one move of 150ms counts several times. The check snaps each top and height to device pixels and compares them exactly, so a change that stays inside one device pixel is not a move, and a slow move counts each time it crosses one (a 0.1px-a-frame creep counts about every fifth frame). A part that takes its shape from the browser store (marked `(saved)` in the report) may move from the skeleton to the page on a first visit, because a first visit cannot know it. That move counts only on the repeat visit. A move of a saved part between two loaded frames counts on every visit. Those parts are the row of the machines, the chips, the trust row and the composer. A move of the header or of the label counts on both visits.

The command exits 2 when it cannot measure. For example, a width of 768px or more, a failed build, a timeout, a missing part or an error in the page gives 2. A missing part gives 2 also when another part moved. The trust row is optional. It may be missing on both sides, but a part on one side only counts as a move. Every other part must be on both sides, so a broken selector gives 2. A page error stops the check at once, also while the page is still in its skeleton, and prints its stack.

`--hold <ms>` changes the hold, `--height <px>` the height of the page, and `--out <dir>` the output folder. `--no-build` uses the build that is there.
