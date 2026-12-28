# The test with no server

Status: item 1 built in PR 1172. Items 2 and 3 built in PR 1175: the run passed on the commit `d42928be1a987c262accc338f0b93c82c50566ef`, which is `main` plus the files of the run, with `main` at `2328bb0ecf3c4bcb7e991c9659aaccef967d8094`, and [the result](../spec.md#62-decided-the-hub-code-goes) is in the spec. Changed from the plan: the tests that only the hub has run apart (`bun run test:e2e:hub`), and only that run starts PostgreSQL. Issue 20 deletes that run. `e2e/shape.ts` starts no hub now.

Wave 5. Spec: [tiller with no server](../spec.md), section 6.2.

## What

1. The browser tests of the product flows run on a real runner at its door, with the scripted driver and no PostgreSQL. A flow that only the hub has goes with the hub in issue 20.
2. One run with no hub in reach: a thread opens at the door, a message starts one turn, a push arrives in a desktop browser, an automation fires.
3. Write the result into the spec.

## Why

It proves each replacement before the hub goes.

## Acceptance check

- The four steps pass on one run, and the record says which commit.

## Tests

- The moved browser tests. Each keeps its score of 60 or more.

## Dependencies

All of waves 1 to 3: 02 to 16.

## Not replaced

These parts work only with the hub today, and no merged task replaces them. Issues 19 and 20 remove them.

- **The threads and the automations of another machine in the Mac app.** The app adds a machine over SSH and starts its runner, but opens no connection to it (`desktop/main/remote.ts:5-7`). Its threads come through the hub only (`shellSources` in `chat/client/threads/sources.ts`). Without the hub, a browser on the Mac at the door of that machine shows them.
- **The icons of repositories.** The runner reads them (`runner/repositories/icon.ts`) and sends them only to the hub (`runner/hub/icons.ts`). The page reads them only from the hub (`web/src/components/repo-mark.tsx`). At the door and in an app with no hub, two letters show.
- **The setting that uploads or changes the icon of a repository** (`web/src/routes/repositories.tsx:377-386`, `web/src/components/repository-marks-setting.tsx`). Only a page of the hub shows it.
- **The sign-out of a phone** (`web/src/routes/settings.tsx:319-335`, `DELETE /v1/devices/current`). The door of `main` has no such path, so only the machine can remove a phone. The branch `feat/web-other-machines` builds it at the door now.
- **The Machines view on the phone**, with the numbers of each machine (`web/src/routes/settings.tsx:457`, `web/src/routes/machines.tsx`).
- **The plan limits of several machines on one screen** (`web/src/api/limits.ts:137-146`). The door gives the limits of its own machine.
- **The folder of a thread with no repository, on the phone** (`web/src/components/thread-home.tsx:58-63`). The door has no path for it.
- **The backend of `bun run dev` in a browser and of `tiller dev`** (`scripts/fake-service.ts`). It imports `platform/`.

`e2e/no-server.ts` asks the runner for `/v1/hub` and reads `HUB_FILE` of `runner/hub/pairing.ts`. Issue 19 removes that one check. The checks of the connections stay.
