// The old-name check of the tiller identifiers spec (section 3.0). It fails
// on a name that a rename slice changed. Slice 1: the bundle id, the launch
// agent label, the runner binary, the data and log folders, the link scheme
// and the client name. Slice 2: the package, the export condition, the
// repository, the CLI, the Codex tool server names, the lint rules, the
// project folder and the environment variables. Each later slice adds its
// own patterns here.
import process from "node:process"

/** The old names of each slice. */
export const OLD_NAME = new RegExp(
  [
    // Slice 1.
    String.raw`agents-runner`,
    String.raw`com\.github\.jrnxf\.agents`,
    String.raw`Application\\? Support/[Aa]gents\b`,
    String.raw`Logs/agents\b`,
    String.raw`agents://`,
    String.raw`DATA_FOLDER\s*=\s*"Agents"`,
    String.raw`(share|state)/agents\b`,
    String.raw`XDG_(DATA|STATE)_HOME/agents\b`,
    String.raw`clientInfo:\s*\{\s*name:\s*"agents"`,
    // Slice 2.
    String.raw`@jrnxf/agents`,
    String.raw`agents-source`,
    String.raw`(?<![@\w])jrnxf/agents\b(?!-)`,
    String.raw`\bAGENTS_[A-Z]`,
    String.raw`(?<![\w~.])\.agents/(?!skills)`,
    String.raw`\bagents/(chat-wall|desktop-wall|drizzle-run|no-raw-sql|podman-boundary)\b`,
    String.raw`agents-plugin`,
    String.raw`meta:\s*\{\s*name:\s*"agents"`,
    String.raw`\bagents_(thread|pr|chat)\b`,
    String.raw`agents-runs`,
    String.raw`"agents":\s*"\./platform/cli\.ts"`,
    String.raw`Usage: agents\b|\.bin/agents\b|\bbunx agents\b`,
    String.raw`(?<![\w./-])(?<![a-z] )agents (start|check|migrate|store|pair|devices|runs|reminders|tickets|model-picks|blocked|reset|sandbox|dev|help|--help)\b`,
    String.raw`\b[Tt]he agents (app|service|repository|project|package|platform|product)\b`,
    // Slice 6: the relay Worker, its queue and its route. Then the Podman, the
    // Postgres and the page layer names, the storage keys, the session cookie,
    // the temporary folders and the names on the host.
    String.raw`agents-relay`,
    String.raw`(hooks|relay)\.example\.com/agents/`,
    String.raw`POST /agents/<`,
    String.raw`routePrefix = "/agents/"`,
    String.raw`(?<![\w-])agents-(sandbox|profile|run-|scratch-|egress-|ws-|queue|access-removals|ticket-changes|page-layer|app\b|note\b|note-|starter|daily-digest|precompress|preload-fonts|pg-|hub\b|desktop-|fake-|host-token-|pack-check-|store-|bundle-)`,
    String.raw`(?<![\w.])agents\.(claude|live-output|build|tools|instance|image)\b`,
    String.raw`(?<![\w.])agents\.slice\b(?!\()`,
    String.raw`\^agents\\\.|LABEL agents\.`,
    String.raw`agents-(\*|<instance>|\$\{[^}]*\})\.slice`,
    String.raw`postgres(ql)?://\S*/agents\b`,
    String.raw`agents-(\$\(date|<date>|\d{4}-)`,
    String.raw`\bagents[:.](feed-display|sidebar|workspace-last|thread-panel|sent-commands|window-settings|source\.tree|threads\.marks|thread\.drafts|settings\.v1|trusted-folders|last-editor)`,
    String.raw`\bagents_(access_removals|ticket_changes|restore)\b`,
    String.raw`__Host-agents_session`,
    String.raw`/srv/agents\b|\bagents\.(env|service)\b|backups/agents\b`,
    String.raw`(?<![\w-])(createuser|createdb|User=|Group=|--owner|-[uog]|--[ug]id=|--role=|--dbname=|enable-linger|systemctl (start|stop|restart|enable|disable|status)( --now)?) ?agents\b`,
  ].join("|"),
)

/** The record of the rename, and this check itself. */
const SKIPPED = [
  "docs/specs/tiller-identifiers/",
  "scripts/old-names.ts",
  "scripts/old-names.test.ts",
]

/**
 * The lines that must keep an old name: an install clears the old label and
 * binary, the relay move and the removal of the old sandboxes on a host name
 * what goes, and decision 0016 names what was renamed (spec section 5.11).
 */
const KEPT: Record<string, readonly string[]> = {
  "runner/launchd/plist.ts": [
    `export const OLD_LABELS: readonly string[] = ["com.github.jrnxf.agents.runner"]`,
  ],
  "docs/host.md": [
    "   The volumes `agents-run-bench-*` stay: they are the inputs of a benchmark, not the work of a run. Podman prints each tag of an image that a filter matches, so the command keeps only the old tags.",
    "7. Run the lists of step 5 again. Only the volumes `agents-run-bench-*` can be left. Old builds can also leave images with no tag. List them with `podman images --filter dangling=true`.",
    "### Move the relay from `agents-relay`",
    "A host set up before the rename has the Worker and the queue `agents-relay` and the route `/agents/*`. The relay of this release has the name `tiller-relay`, writes to the queue `tiller-relay` and takes only `/tiller/`. Do this move once. No delivery is lost: the new queue keeps each message for 14 days until the service pulls it, and GitHub can redeliver an event of the past 3 days.",
    "9. Remove the route `hooks.example.com/agents/*` from the Worker. Delete the old queue with `bunx wrangler queues delete agents-relay`.",
    "   podman ps --all --filter name=^agents-run- --filter name=^agents-egress-",
    "   podman volume ls --filter name=^agents-run- --filter name=^agents-scratch-",
    "   podman images --filter reference=localhost/agents-sandbox --filter reference=localhost/agents-sandbox-ensure --filter reference=localhost/agents-profile",
    "   podman ps --all --quiet --filter name=^agents-run- --filter name=^agents-egress- | xargs -r podman rm --force",
    "   Remove the workspace (`agents-run-`) and the `/tmp` files (`agents-scratch-`) of each old run:",
    "   podman volume ls --quiet --filter name=^agents-run- --filter name=^agents-scratch- | grep -v '^agents-run-bench-' | xargs -r podman volume rm",
    "   podman images --format '{{.Repository}}:{{.Tag}}' --filter reference=localhost/agents-sandbox --filter reference=localhost/agents-sandbox-ensure --filter reference=localhost/agents-profile | grep -E '^localhost/agents-(sandbox|sandbox-ensure|profile):' | xargs -r podman rmi",
  ],
  "docs/release.md": [
    "   - `bun run test:live sandbox` runs `claude` in a real sandbox, with a local bare repository in place of GitHub. Its memory check also needs the volume `tiller-run-bench-golden-babel`, and skips without it. A machine that ran `v0.1.0-pre.37` or older has it under the old name. Copy it once: `podman volume create tiller-run-bench-golden-babel && podman volume export agents-run-bench-golden-babel | podman volume import tiller-run-bench-golden-babel -`.",
  ],
  "runner/launchd/paths.ts": [`export const OLD_BINARY_FILE = "agents-runner"`],
  "docs/decisions/0016-the-app-is-named-tiller.md": [
    "| Repository | This repository is `jrnxf/tiller`. The old project that had the name first moved to a new name. GitHub redirects `jrnxf/agents` to `jrnxf/tiller` |",
    "| npm | The app leaves npm. No release goes to npm, and no new package name goes there. The owner may deprecate `@jrnxf/agents` |",
    "| `@jrnxf/tiller` is free on npm. The owner holds the `@jrnxf` scope, because the owner published `@jrnxf/agents` there | The npm registry, read on 2026-12-22 |",
    '| "agents" for good | It is the plural of the thing the app runs, so the name of the screen "Agents" and the name of the app read the same. The `bunx agents` command already runs a different package (README) |',
    "- The npm package `@jrnxf/agents` gets no new version. The owner picked its replacement on 2026-12-23: the app installs from the GitHub release file, and reads the agents and skills from `~/.config/tiller` (identifiers spec, section 4).",
  ],
  // The message that tells an owner to move a profile out of the old folder, and its tests.
  "platform/profile/load.ts": [
    "export const MOVE_PROFILE_ERROR = `A profile file or folder is in ${OLD_PROFILE_DIR}/, and tiller reads only ${PROFILE_DIR}/: move the profile files to ${PROFILE_DIR}/. For a profile with an image file, also change \\`AGENTS_BASE\\` to \\`TILLER_BASE\\` in the \\`ARG\\` and \\`FROM\\` lines, then approve it again`",
  ],
  "platform/profile/load.test.ts": [
    '    expect(await reasons({ [`.agents/${name}`]: "{}" })).toEqual([',
    "// limit, so a read of such an entry in .agents/ made a valid profile invalid.",
    'test("a valid profile in .tiller/ stays valid when .agents/ holds an entry that the mirror cannot read", async () => {',
    '    ".agents/profile.json": "a folder",',
    '    ".agents/Containerfile": "a link",',
    '    const old = paths.find((path) => path.startsWith(".agents/"))',
    'test("with a profile file in both folders, .tiller/ counts and .agents/ does not", async () => {',
    '      ".agents/profile.jsonc": "{}",',
  ],
  "platform/repo/mirror.test.ts": [
    '  // Bug: "a link or a folder in .agents/ makes a valid .tiller/ profile',
    '    await Bun.write(join(work, ".agents/profile.json/x"), "x")',
    '      join(work, ".agents/Containerfile"),',
    '        ".agents/profile.json",',
    '        ".agents/Containerfile",',
    '        ".agents/profile.jsonc",',
  ],
}

/** Each line of `text` with an old name, as `path:line: text`. */
export function oldNames(path: string, text: string): string[] {
  if (SKIPPED.some((skip) => path.startsWith(skip))) return []
  const kept = KEPT[path] ?? []
  const found: string[] = []
  for (const [index, line] of text.split("\n").entries()) {
    if (!OLD_NAME.test(line) || kept.includes(line)) continue
    found.push(`${path}:${index + 1}: ${line.trim()}`)
  }
  return found
}

if (import.meta.main) {
  const listed = Bun.spawnSync(["git", "ls-files", "-z"], { stderr: "inherit" })
  if (listed.exitCode !== 0) process.exit(1)
  const found: string[] = []
  for (const path of listed.stdout.toString().split("\0")) {
    if (path === "") continue
    const file = Bun.file(path)
    // A file that git tracks can be gone from the work tree before a commit.
    if (!(await file.exists())) continue
    const text = await file.text()
    if (text.includes("\0")) continue
    found.push(...oldNames(path, text))
  }
  if (found.length > 0) {
    console.log(found.join("\n"))
    console.log(
      `\n${found.length} line(s) hold an old name (the tiller identifiers spec, section 3.0).`,
    )
    process.exit(1)
  }
}
