# The trust refusal does not tell the owner the reason

Status: done in PR 941. Measured before the fix: a marked folder with mode 0777 got "This folder is not trusted, or it failed the trust check. Trust it again on the Mac." Now it gets the code `folder_check_failed` with "This folder failed the trust check: another user can write <folder>. ...", which the Mac shows with no trust dialog, and the trust call names the same cause. The test "a marked folder that another user can write names the cause, not a new trust" guards it. Each check keeps its first cause in the check state (`fail` in `runner/repositories/path.ts`), so the many boolean checks keep their shape. An ACL failure names the folder of the mark, because the ACL read lists the paths in batches and does not say which one failed.

Spec: [the runner](../spec.md), section 5.11, the repository list and the trust mark.

## What happens

The trust rule has many reasons to refuse a folder. The code finds the reason, and then drops it. So the text that the owner sees names no cause.

1. **A mark on a folder.** `canHoldMark` (`runner/repositories/path.ts:1309-1331`) checks the home folder, the temp folder, the owner and the write bits of the folder, the files that Claude Code loads, the folders above, the git setup and the ACLs. It returns only a boolean. `add` and `trust` then throw `FolderTooWide` (`runner/repositories/list.ts:146-148` and `:163-165`). Its text is "<folder> cannot be trusted. It failed the trust check, for example because it is too wide, another user can change a part of it, or it holds a path that is not valid UTF-8." (`runner/repositories/list.ts:47`). It lists example causes, but not the one that applies. The server sends that text with the code `folder_too_wide` (`runner/server/server.ts:620-622` and `:646-648`).
2. **A thread in a marked folder.** `trusted` (`runner/repositories/list.ts:179-212`) returns `{ kind: "untrusted" }` with no field (`runner/repositories/list.ts:63`). It returns this kind when no mark covers the folder. It also returns it when a mark covers the folder, but `ownPath` finds a folder or a file on the way that is not the owner's alone (`runner/repositories/path.ts:1253-1280`). The thread host then refuses with "This folder is not trusted, or it failed the trust check. Trust it again on the Mac." (`runner/thread/host.ts:680-684` and `:767`). In the second case the folder has a mark already.

The spec lists the causes of `folder_too_wide` (`docs/specs/runner/spec.md:563`). With only a boolean, a text can at most repeat that list. It cannot say which cause applies.

## Why

The owner cannot fix a refusal without its cause. The text of case 2 asks the owner to trust a folder that has a mark. Section 5.11 already avoids this for `git_folder_exposed`: "It is not `folder_untrusted`, which would ask the owner to trust a folder that is trusted already." (`docs/specs/runner/spec.md:569`)

## What to do

1. Make `canHoldMark` return the reason when it refuses. One option: `{ ok: true } | { ok: false; reason: Reason; path: string }`. `Reason` names each check, such as the home folder, the temp folder, a folder of another user, a folder that another user can write, a loaded file, a folder above, the git setup and an ACL. `path` is the path that failed.
2. Make `ownPath` return the same reason when it refuses with no writer.
3. Give `FolderTooWide` the reason and the path, and give the `untrusted` kind of `Trust` an optional reason and path.
4. Write one refusal text for each reason. Each text names the path and the one cause, and says what the owner can do.
5. Keep the current text, or a shorter one with no trust-check clause, only for a folder that no mark covers.
6. Update section 5.11 with the new texts.

## Acceptance check

- A folder that another user can write gets a `folder_too_wide` text that names that folder and that cause.
- A thread in a marked folder, whose folder another user can now write, gets a text that names that folder and that cause, not "This folder is not trusted, or it failed the trust check. Trust it again on the Mac."
- A thread in a folder that no mark covers still gets the current text, or a shorter one with no trust-check clause.
- `bun preflight` passes.

## Tests

One runner test, bug name "a marked folder that another user can write names the cause, not a new trust". It marks a folder, opens its write bits to others, and checks the refusal text of the next `thread.create`. The existing `canHoldMark` tests in `runner/repositories/list.test.ts` change to check the reason.

## Dependencies

PR 851 (merged) changed the `git_folder_exposed` refusal in the same files (`list.ts`, `path.ts`, `host.ts` and `list.test.ts`) and in section 5.11 of the runner spec. It changed the return value of `ownPath`, which item 2 changes. It did not change `canHoldMark`, the `untrusted` kind or its text. Open PR 861 adds one case to the `git_folder_exposed` tests in `list.test.ts`. The one that lands second rebases on the other.

<!--
Sources of each fact:
- canHoldMark returns a boolean, and its checks: read, runner/repositories/path.ts:1309-1331 on origin/main 195be5f48.
- add and trust throw FolderTooWide when canHoldMark is false: read, runner/repositories/list.ts:146-148 and :163-165 on origin/main 195be5f48.
- The FolderTooWide text: read, runner/repositories/list.ts:47 on origin/main 195be5f48.
- The server sends it as folder_too_wide: read, runner/server/server.ts:620-622 and :646-648 on origin/main 195be5f48.
- trusted returns { kind: "untrusted" } with no field: read, runner/repositories/list.ts:63 and :179-212 on origin/main 195be5f48.
- ownPath refuses with writer null for a folder or a file that is not the owner's alone: read, runner/repositories/path.ts:1253-1280 on origin/main 195be5f48.
- The untrusted refusal text: read, runner/thread/host.ts:680-684 and :767 on origin/main 195be5f48.
- The spec lists the causes of folder_too_wide: read, docs/specs/runner/spec.md:563 on origin/main 195be5f48.
- The spec quote on git_folder_exposed: read, docs/specs/runner/spec.md:569 on origin/main 195be5f48.
- That a marked folder with a folder of another user on the way gets "This folder is not trusted, or it failed the trust check. Trust it again on the Mac.": read, not measured.
-->
