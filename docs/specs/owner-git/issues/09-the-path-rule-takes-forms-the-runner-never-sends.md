# The path rule of the owner commit takes wire forms that the runner never sends

Status: done in PR 947. Measured before the fix: the unquoted path `a<tab>b` committed the file `a<tab>b`.

Spec: [the owner's git buttons](../spec.md), section 5.2, "The commit". The wire form of a name is in [the thread protocol](../../thread-protocol/spec.md), section 5.3, the `unreadable` row.

## What happens

The changes list sends each path in one form (`wirePath`, `runner/thread/changes.ts:535`). A valid UTF-8 name goes as it is. A name that is not UTF-8, starts with `"` or holds a byte below 0x20 or 0x7f goes as git quotes it.

The owner commit turns each ticked path back into bytes with `pathBytes` (`runner/github/commit.ts:88-124`). Its doc comment says that it refuses a quoted path with no escape, or with an escape that git never writes (`:81-87`). But the rule also takes five forms that `wirePath` never sends:

- an unquoted tab,
- an unquoted DEL,
- an unquoted lone surrogate, which turns into U+FFFD and so names another file,
- a quoted octal form of a valid UTF-8 name, such as `"\303\251"`,
- a quoted `"a\\b"`.

The schema of `git.commit` takes any path that is not empty (`chat/protocol/commands.ts:227-237`). So the commit takes a path in a form that no row of the changes list shows. One of the forms names another file than its text.

## What to do

1. Export `wirePath` from `runner/thread/changes.ts` (`:535`).
2. In `commit`, refuse a path unless `wirePath(bytes.toString("latin1")).path` is the same as the path.
3. Remove the checks that this rule covers (`runner/github/commit.ts:98` and `:105-117`), and make the doc comment true. The new rule does not refuse a 0 byte, because `wirePath` gives a NUL back as `"\000"`. `pathProblem` (`runner/github/commit.ts:69`, called at `:271`) still refuses it, so the doc comment says so.

## Acceptance check

- Each of the five forms gets "A ticked path is not a name".
- Each form that the runner sends still commits.
- `bun preflight` passes.

## Tests

One runner test, bug name "a quoted path that the runner never sends commits a file". It sends the five forms, and checks that each one is refused and the branch does not move.

## Dependencies

Issues 08 and 10 change the same file (`runner/github/commit.ts`). Each one that lands later rebases on the ones before it.

<!--
Sources of each fact:
- wirePath and its rule: read, runner/thread/changes.ts:535 on origin/main 195be5f48. It is not exported (read).
- pathBytes, its doc comment, its regex and checks: read, runner/github/commit.ts:81-124 (the check of a body with no escape at :98, the octal checks at :105-117) on origin/main 195be5f48.
- pathBytes takes the five forms, and the rule wirePath(bytes.toString("latin1")).path === path refuses them: measured with Bun 1.4.5, a copy of both functions from origin/main e20a5f505. Both functions are the same on 195be5f48 (read).
- The forms that the runner sends ("a\tb", "\"lead", "a\001b", "n\376") pass both rules, and a round trip of each name of 1 or 2 bytes after "n" gave 0 failures: measured, the same run.
- The schema takes any path that is not empty: read, chat/protocol/commands.ts:227-237 on origin/main 195be5f48.
-->
