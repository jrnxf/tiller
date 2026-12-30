# Race-free change counts

Implemented for the Changes panel. See [the thread protocol](../../thread-protocol/spec.md#the-changes-of-the-place) and `runner/thread/change-files.ts`.

## Why the read changed

The previous guard listed filter drivers and disabled them in later Git calls. Each process could see a different config. The same marker fixture produced a marker in 51 of 100 reads on main and none in 100 on the fixed reader.

A work-tree diff can run a clean or process filter. Even a raw, uncached `diff-index` may hash a file whose timestamp leaves Git unsure whether the index is current. Refreshing a temporary index has the same problem. The new reader does neither.

## What Git reads

- `diff-index --cached` compares the commit with the index. `diff-tree` compares the merge base with the commit. Neither compares a file on disk. A push still includes a committed change even if the working copy undoes it.
- `ls-files --stage --debug -v -z` supplies modes, object IDs, stages, flags and stat data. Git handles split and sparse indexes. The debug format can change. An unknown record fails the read so the watch keeps the last list.
- `ls-files --others --exclude-standard` supplies untracked paths. The watcher still uses `check-ignore`. The reader uses `check-attr` for line endings, binary marks and filter names. Only the commit button needs to know which shown paths have a clean or process command. The reader looks up those settings after counting. No command receives a list of drivers to disable.
- One `cat-file --batch-check` sizes the local blobs before one `cat-file --batch` returns the selected contents. Neither uses filters or text conversion. A missing required blob fails the read. A gitlink names a commit in a different repository. The reader checks the submodule's HEAD and ignores its dirty files. If the submodule has no usable HEAD, its staged commit stands. An incomplete checkout cannot hide other edits or expose its absolute path in an error.
- Each call still uses `SAFE_CONFIG`, the hook guard and disabled trace targets. In particular `--no-lazy-fetch` prevents a partial clone from starting a fetch. The owner commit and draft commands have their own rules. This change covers the background change reader only.

## What the runner reads

The runner reads the index timestamp before listing entries. It reuses the parsed listing only when the index identity, size and nanosecond timestamps agree and the change time is more than a second old. It checks the type, size, inode, timestamps and executable bit of indexed paths in asynchronous batches. It compares files with ambiguous timestamps, handles conflict entries as one path and respects skip-worktree and assume-unchanged. A symlink contributes its target text. With `core.symlinks=false`, a regular file can represent a tracked link. A directory replaced with a link loses its tracked children. A regular file must still have the same identity and timestamps after the read. A file that changes while open, a FIFO or an unreadable file keeps a row without counts. An inaccessible folder keeps only known staged and committed changes.

Use Git's text and eol attributes, legacy crlf settings and `core.autocrlf` to decide when to convert CRLF to LF. Preserve CRLF already in the index under automatic conversion. Preserve raw bytes for `-text` and ordinary files with conversion off. Comparing raw bytes everywhere would count a clean two-line CRLF checkout as two additions and two removals. Converting every file would hide a real edit under `-text`. A missing final newline matters. Automatic conversion checks lone carriage returns, NULs and the ratio of control characters to printable bytes. The runner does not expand `ident`, convert `working-tree-encoding` or run external filters. A touched file with an expanded ID, a different checkout encoding or LFS contents can therefore appear edited. The reader also ignores replacement objects. A `git replace` on HEAD can give a different comparison in Git.

The 32MiB budget for line counts goes to small files first. Each side must fit in 8MiB. The runner streams a possible byte-for-byte match through a blob hash outside that budget. This suppresses stat-only rows even on a copied tree. A checkout that needs line-ending conversion may still differ from the raw blob when it exceeds the budget. The watch saves each finished row, even across a timeout. It retries deferred counts and files that changed during a read.

For a two-sided text edit, the runner assigns integers to lines and removes lines present on only one side before looking for a common subsequence. Those lines still count toward the totals. A complete rewrite counted at 200,000 lines per side. At 200,001 it exceeded the 400,000-line limit. The limit of two million comparisons still applies after pruning. Reversing 3,000 distinct lines hit it. Files over either limit retain a row without counts.

## Checks on 2026-12-28

Git 2.54.0 and Bun 1.4.5 on Linux. For the before/after run, each of 100 fresh temporary repositories got one read of the marker fixture from `runner/thread/changes.test.ts`. The tally included markers left by reads that failed. Main (`c71e1d1b`) left 51 markers and the fixed reader left none. The committed test also passed 25 times with four reads each. Each run replaced the config during the reads and included a same-size edit in the second of the index write, a monitor, filters and a dirty submodule with its own driver. The test requires no particular interleaving.

An independent review used a smaller filter fixture. Each cell below covers 100 reads. The shared memo run reused the watch cache.

| Config swap interval | Main | First draft |
|---|---:|---:|
| 0ms | 19 | 0 |
| 2ms | 16 | 0 |
| 5ms | 40 | 0 |
| 2ms, shared memo | 38 | 0 |

The tests cover stat-only changes, CRLF, missing final newline, missing local objects, binary files, unreadable paths, file swaps, full rewrites and an unborn submodule. Separate temporary repositories checked SHA-256, sparse and split indexes, intent-to-add, a conflict, an unborn branch, a mode flip, a link edit, a rename and automatic CRLF conversion. CI runs on Linux. It does not exercise the macOS safe open with `O_NOFOLLOW_ANY`.

### Counting lines

On 479 modified text pairs from the ranges below, both libraries gave the same counts. These library timings predate the pruning step. They are the median of five passes after one warm-up, including tokenization, without disk I/O. Both versions clear the seven-day release rule.

| Library | Licence | Unpacked | Published | Median | Maintenance |
|---|---|---:|---|---:|---|
| [@jest/diff-sequences 30.5.0](https://www.npmjs.com/package/@jest/diff-sequences/v/30.5.0) | MIT | 45,595 bytes | 2026-08-28 | 158ms | Maintained in Jest. Latest package release at measurement |
| [diff 8.0.4](https://www.npmjs.com/package/diff/v/8.0.4) | BSD-3-Clause | 519,469 bytes | 2026-03-23 | 1,034ms | Already pinned here. Upstream released 10.0.1 on 2026-12-23 |

Use Jest's sequence differ. It counts common lines directly and lets the runner bound comparisons. It adds one dependency. Bun 1.4.5 returned an undefined default from the ESM wrapper, so the runner uses the typed CommonJS entry.

### Comparison with Git

Each range ends at the named commit and starts 20 or 50 first parents earlier. The reader compared a clean checkout of the tip with that base. The reference was `git diff --no-renames --numstat` plus `--name-status` over the same commits. Overlapping ranges count separately.

| Repository | Tracked files | Tip | Rows over 20 commits | Rows over 50 commits |
|---|---:|---|---:|---:|
| [slugify](https://github.com/sindresorhus/slugify/commit/99b35c2b0d6ccfad2b96ba9ce6997c6365b9a4b7) | 13 | `99b35c2` | 7 | 13 |
| [Flask](https://github.com/pallets/flask/commit/49943b5a94413a530761350f04e896f76e8d620e) | 236 | `49943b5` | 38 | 60 |
| [ripgrep](https://github.com/BurntSushi/ripgrep/commit/496a9db8afade4e21334133af92fabff15f7cf4e) | 231 | `496a9db` | 40 | 67 |
| [jq](https://github.com/jqlang/jq/commit/84882169b9b420547e3b2a28aa7c68570984d4b6) | 440 | `8488216` | 23 | 33 |
| [Go](https://github.com/golang/go/commit/9affd0ffedd88def8409d99a04ac54a53fec1dc1) | 16,824 | `9affd0f` | 89 | 168 |

All 538 paths and marks matched, with no extra uncommitted rows. Counts matched on 527. Each difference below came from the choice of edit script. Both libraries found a shorter edit than Git's default heuristics. Running Git again with `--minimal` matched both counts in all eleven cases. The total difference was 83 fewer additions and 83 fewer removals.

| Repository | Commits | Path | Git +/− | Runner +/− |
|---|---:|---|---:|---:|
| slugify | 20 | `test.js` | 673/140 | 667/134 |
| slugify | 50 | `index.d.ts` | 270/96 | 251/77 |
| slugify | 50 | `test.js` | 702/82 | 697/77 |
| Flask | 20 | `tests/test_appctx.py` | 11/17 | 10/16 |
| Flask | 20 | `uv.lock` | 740/849 | 721/830 |
| Flask | 50 | `tests/test_reqctx.py` | 30/106 | 28/104 |
| Flask | 50 | `uv.lock` | 941/801 | 915/775 |
| ripgrep | 50 | `crates/cli/src/decompress.rs` | 232/25 | 231/24 |
| Go | 20 and 50 | `src/cmd/cgo/doc.go` | 64/110 | 63/109 |
| Go | 50 | `src/cmd/compile/internal/ssa/_gen/generic.rules` | 14/14 | 12/12 |

### Read time

Median of seven reads after one warm-up per case. Fresh reads started with an empty memo. Repeat reads shared the watch memo and refs. The baseline was `c71e1d1b`. Times include Git startup. Ordinary files had 151 lines with the last line edited. The 100-file case with 150 changes added 50 new files.

| Tracked files | Change | Fresh main → fixed | Repeat main → fixed |
|---:|---|---:|---:|
| 100 | 3 edits | 17.3ms → 18.9ms | 8.0ms → 8.5ms |
| 100 | 150 changes | 21.1ms → 28.0ms | 10.9ms → 10.0ms |
| 10,000 | 3 edits | 63.4ms → 53.1ms | 14.5ms → 22.9ms |
| 10,000 | 150 edits | 64.3ms → 59.1ms | 17.0ms → 29.4ms |
| 150 | Rewrite all 1,400 lines each | 56.1ms → 82.4ms | 37.1ms → 11.1ms |
| 1,000 | Reindent all 500 lines each | 88.4ms → 161.5ms | 78.0ms → 19.0ms |
| 3,000 | Copy 120MB of unchanged files | 210.7ms → 225.9ms | 9.6ms → 35.1ms |
| 1 | Touch 40MiB | 71.7ms → 49.2ms | 7.0ms → 8.2ms |
| 100,000 | 3 edits | 98.7ms → 336.6ms | 61.3ms → 162.5ms |

The first draft timed out on both bulk edits. With the new reader and an 85ms test deadline, consecutive reads of the reindent finished 229, 681 and then all 1,000 rows. The copied tree and the touched file gave zero rows on every read. A changed 30MiB file beside a touched 4MiB file gave just the large row on three reads.

Large repeat reads still cost more than main because the runner checks work-tree files itself. For 100,000 files, the median longest gap between ticks of a 2ms timer was 4ms on main and 8ms on the fixed reader. The first draft took 423ms for a repeat read in a separate run.

### Other Git views

[VS Code's getStatus](https://github.com/microsoft/vscode/blob/cf7f2fc413db5784bb4b103ada8fa7b27cc3fbfb/extensions/git/src/git.ts#L2945-L2968) builds `status -z` with optional locks off. Its [diffBetweenWithStats](https://github.com/microsoft/vscode/blob/cf7f2fc413db5784bb4b103ada8fa7b27cc3fbfb/extensions/git/src/git.ts#L2001-L2019) uses `diff --raw --numstat`. [GitHub Desktop's getStatus](https://github.com/desktop/desktop/blob/c946f77afcd5a98804cf5ec18c713b106da5f3f7/app/src/lib/git/status.ts#L207-L230) uses `--no-optional-locks status --branch --porcelain=2 -z`. Its [binary detection](https://github.com/desktop/desktop/blob/c946f77afcd5a98804cf5ec18c713b106da5f3f7/app/src/lib/git/diff.ts#L970-L982) uses `diff --numstat -z`.
