# The trust step on the runner's mark

Status: built. Item 4 is built in PR 945: the button shows when the source has a list (a failed first read of the list shows the screen without its rows, with no retry; a failed read after "Trust and add" keeps the button and the last rows, and says so in the header), the dialog is the same component as the new thread page with "Trust and add", and the hidden check covers step 7 in `desktop/e2e/new-folder.spec.ts`. The sidebar count of Repositories counts the folders of the list too. The repository menu of a new thread lists the folders of the runner's list. Changes from the plan: the old key goes with a direct `localStorage.removeItem` at start, not a `remove` of the storage port, and the hidden check serves the list from routes of its own, not from `desktop/test/fake-runner.ts`.

Spec: [the screens of a thread](../spec.md), sections 5.13 and 5.14. Runner: [the runner](../../runner/spec.md), rule 9 and section 5.11, and [runner issue 12](../../runner/issues/12-trust-mark.md). Desktop shell: [the desktop shell](../../desktop-shell/spec.md), section 5.13 (the Repositories row and "Add a repository").

## Why

Runner issue 12 makes the runner refuse `thread.create` in a folder with no trust mark, with `folder_untrusted`. It adds `POST /v1/repositories` with `{folder, trust}`, on the socket only. That is the only way to set a mark (runner rule 9).

The app does not call that path yet:

- The dialog "Trust this folder?" (issue 06) keeps its marks in a store of the app, under the key `tiller.trusted-folders.v1` of the window storage (`chat/client/trust.ts`, `web/src/api/new-thread-ports.ts`). The runner never sees them.
- The desktop shell hides "Add a repository", because the runner had no list.

Runner issue 12 landed in PR 549, so the runner refuses each thread in a new folder, and no screen can trust the folder. "Trust and start" sets a mark in the app, and then the runner refuses the same `thread.create`. This issue connects the screens to the runner's mark.

## What

1. **A client for the list.** `chat/client/repositories.ts` reads `GET /v1/repositories` and sends `POST /v1/repositories`, with the schemas of `chat/protocol/repositories.ts` and the `Protocol-Version` header. A non-2xx answer gives the `{ code, message }` of the runner.
2. **The trust check reads the runner.** The new thread page reads the list (a TanStack query, again after each mark). A folder needs the dialog when no row with `trusted: true` holds it or a folder above it. `needsTrust` of `chat/client/trust.ts` stays, as the pure rule. The runner compares real paths, and the app compares the path that it has. When the two differ, the runner refuses, and item 5 opens the dialog.
3. **"Trust and start".** It sends `POST /v1/repositories` with `{folder, trust: true}`. It sends `thread.create` only after a 2xx answer. Any other answer sends no `thread.create`, keeps the draft, and shows the text of item 5. The flow is one pure function in `chat/client/trust.ts` that the page and "Add a repository" call.
4. **"Add a repository".** The button of the Repositories screen of the desktop shell shows. It opens the folder dialog (`chooseFolder()`), then the same dialog "Trust this folder?", with "Trust and add" and "Cancel". "Trust and add" sends `POST /v1/repositories` with `trust: true`. The Repositories rows and the repository menu of a new thread add each folder of the list that no summary names, with the label rule of section 5.2.
5. **A text for each refusal.** Each code gets its own text. The draft stays in each case.

   | Answer | Where | What the app does |
   |---|---|---|
   | `folder_untrusted` on the receipt of `thread.create` | Mac | Opens the dialog for the folder again. The mark is gone, or the app read another path than the runner |
   | `folder_untrusted` on the receipt of `thread.create` | Phone | The runner's message of `folder_untrusted` under the composer |
   | 400 `folder_missing` from `POST` | Mac | Closes the dialog. "This folder is not on this Mac. Choose another folder." |
   | 400 `folder_too_wide` from `POST` | Mac | Keeps the dialog open, and shows the runner's message of `folder_too_wide` |
   | 400 `folder_private` from `POST` | Mac | The same, with the runner's message of `folder_private` |
   | 400 `body_invalid` from `POST` | Mac | Closes the dialog and shows the runner's message. It is a bug of the app, so it gets no text of its own |
   | 404 `path_unknown` from `GET` or `POST` | Mac | An older runner, with no list and no refusal. The app uses the fallback of item 7, and "Trust and start" sends `thread.create` with no `POST` |
   | 503 `runner_unreachable` or 504 `runner_timeout` of the bridge | Mac | Closes the dialog. The line "The runner did not answer. Send works when it answers." No `thread.create` |

6. **The store of the app goes away.** Remove `trustMarks`, `TrustMarks` and `TRUST_KEY` from `chat/client/trust.ts`, and `appTrust` from `web/src/api/new-thread-ports.ts`. At start, the app removes the key `tiller.trusted-folders.v1` one time. The storage port (`StoragePort` of `chat/client/threads/marks.ts`) gets a `remove` for it. The rename of the keys to `tiller` took this step out again, because nothing writes the key under the new name. It does not move the old marks to the runner, for two reasons:
   - The first start of runner issue 12 already marks the folder of each thread in the store. The app set a mark only on "Trust and start", which then sent `thread.create`. So each old mark of a folder with a thread is on the runner already.
   - The first start skips the home folder and each folder above it, on purpose: a mark there trusts each folder below it. A move of the old marks would set those marks again.

   The cost: a folder that the owner trusted but where no thread started shows the dialog one more time.
7. **The phone keeps the fallback of section 5.14.** No device trusts a folder through the hub (runner rule 9), so the phone never sends `POST /v1/repositories`. Until the hub copy spec carries the list, the phone counts a folder as trusted when a summary of a thread names it: a thread ran there, so the Mac trusted it. Each other folder shows "Trust it on the Mac first". When a mark is gone and the phone sends anyway, the runner refuses, and item 5 shows its text.

## Acceptance check

In the hidden desktop check (`bun run test:desktop`), on the fake runner of `desktop/test/fake-runner.ts`. The fake runner serves `GET` and `POST /v1/repositories`, and refuses `thread.create` in a folder with no mark with `folder_untrusted`, as runner issue 12 does. The check stubs `dialog.showOpenDialog` in the main process, so no window shows.

1. Start the shell with a fake runner that holds no mark. Open the new thread page.
2. Pick "Choose a folder". The stub gives `/home/user/code/new-repo`. Type a task and send. The dialog "Trust this folder?" shows. The fake runner got no `POST`.
3. Pick "Cancel". The draft stays. The fake runner got no `POST /v1/repositories` and no `thread.create`.
4. Send again, and pick "Trust and start". The fake runner gets `POST /v1/repositories` with `{folder: "/home/user/code/new-repo", trust: true}`, then `thread.create`. The new thread opens with its first message.
5. Start a second thread in the same folder. No dialog shows.
6. Set the fake runner to answer the next `POST` with 400 `folder_missing`. Pick a new folder and pass the dialog. The page shows "This folder is not on this Mac. Choose another folder.", keeps the draft, and the fake runner got no `thread.create`.
7. Open Repositories. "Add a repository" shows. Pick it, pass the dialog with "Trust and add". The fake runner gets `POST` with `trust: true`, and the folder shows as a row.

And:

- With a window storage that holds the old trusted folders key, no `POST` goes to the runner for its folders. The removal of that key went with the rename of the storage keys (identifiers spec, section 5.6).
- A run of `bun run test:desktop` passes, and `bun preflight` passes.

## Tests

Only tests that guard a named risk.

1. "a thread starts in a folder that the runner refused to trust": a unit test of the flow of item 3 in `chat/client/trust.test.ts`. One table: a 2xx sends `thread.create` after the `POST`. `folder_missing`, `folder_too_wide`, `body_invalid`, 503 and 504 send no `thread.create`. A 404 `path_unknown` sends `thread.create` with no `POST`.
2. "a new folder cannot start a thread after the runner update": a hidden desktop check, `desktop/e2e/new-folder.spec.ts`, steps 1 to 4 of the acceptance check. Score 80: the start of a thread in a new folder is a core flow, and only this level proves that the page calls the path and that the bridge passes a `POST` to it.

The rule "a folder inside a trusted folder is trusted" keeps its test of issue 06 in `chat/client/trust.test.ts`.

No test for these:

- The refusal texts: copy, not a contract (`docs/testing.md`).
- The removal of the old key: no bug of the owner follows from a key that stays, because the app no longer reads it.
- The phone fallback: the runner refuses a folder with no mark, so a wrong fallback shows a refusal, not a thread in an untrusted folder.
- "Add a repository": it calls the same flow as item 3, which test 1 covers.

## Files

New: `chat/client/repositories.ts`, `desktop/e2e/new-folder.spec.ts`.

Changed: `chat/client/trust.ts`, `chat/client/trust.test.ts`, `chat/client/index.ts`, `chat/client/threads/marks.ts` (`remove` of the storage port), `web/src/api/new-thread-ports.ts`, `web/src/routes/protocol-new-thread.tsx`, `web/src/routes/repositories.tsx`, `web/src/api/workspace-view.ts` (the rows of the list), `web/src/api/fake-source/http.ts` and `web/src/api/fake-source/store.ts` (the list paths and the refusal in the fake source of dev builds), `desktop/test/fake-runner.ts`, and this issue file (its status).

## Dependencies

Runner issue 12 (PR 549): the paths, the refusal and the first-start marks. Issue 06 of this spec: the dialog and the page. Desktop shell issue 09: the Repositories screen.

Later: the hub copy spec carries the list to the phone (runner spec section 5.11, "Through the hub"). Then item 7 reads the list in place of the summaries.

## What it does not do

- `PATCH` and `DELETE /v1/repositories/:id`: a later issue of the desktop shell, with a way to take back a mark on the Repositories screen.
- The trust of a worktree that the runner made: runner issue 13.
