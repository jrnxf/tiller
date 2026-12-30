// The parse of the paths that a git config names (runner spec 5.11), on the
// fixed text of `git config --includes --show-origin --null --list`.
import { expect, mock, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import * as tools from "../system/tools"
import { configPaths } from "./git-config"

// Bug: the rule read no path of the config, so an included file or a hooks
// folder outside the repository that another user could write let them run
// a command at the agent's next git call. Then it read only the first word
// of a command, so `sh <script>`, `true;<script>` and `!<script>` ran a
// script that another user could write. Then it missed a quoted command that
// a shell runs again (`sh -c 'exec <script>'`), a path after an `=`, and the
// keys of a mail program, a tunnel, a web server and an `ext::` address.
test("each config file, included file, hooks folder and program of a config counts", () => {
  const text = [
    "file:.git/config",
    "core.bare\nfalse",
    "file:.git/config",
    "core.hooksPath\n../hooks",
    "file:.git/config",
    "include.path\n../../inc/a.cfg",
    "file:.git/../../inc/a.cfg",
    "include.path\nb.cfg",
    "file:.git/../../inc/b.cfg",
    "z.w\n2",
    "file:.git/config",
    "include.path\n~/more.cfg",
    "file:.git/config",
    "include.path\n/etc/shared.cfg",
    "file:.git/config",
    "core.hookspath\n~/hooks",
    "file:.git/config",
    "core.fsmonitor\n/srv/tools/monitor.sh",
    "file:.git/config",
    'core.sshcommand\n"/opt/my tools/ssh" -i key',
    "file:.git/config",
    "diff.pdf.textconv\n./tools/conv --text",
    "file:.git/config",
    "filter.lfs.clean\ngit-lfs clean -- %f",
    "file:.git/config",
    "credential.helper\nosxkeychain",
    "file:.git/config",
    "core.pager\n!./pager",
    "file:.git/config",
    "core.editor\n~/bin/edit",
    // The script of a program, and each command after the first.
    "file:.git/config",
    "core.fsmonitor\nsh /srv/w/fsmon.sh",
    "file:.git/config",
    "core.fsmonitor\ntrue;/srv/w/after.sh",
    "file:.git/config",
    "credential.helper\n!/srv/w/helper.sh get",
    "file:.git/config",
    "filter.x.clean\nsh '/srv/w/my clean.sh' %f",
    "file:.git/config",
    "core.sshcommand\nenv /srv/w/ssh.sh -o UserKnownHostsFile=/dev/null",
    "file:.git/config",
    "core.pager\nless|/srv/w/tee.sh&&(/srv/w/sub.sh)",
    // Keys that run a command, past the first word.
    "file:.git/config",
    "remote.origin.uploadpack\n/srv/w/upload.sh",
    "file:.git/config",
    "remote.origin.receivepack\n/srv/w/receive.sh",
    "file:.git/config",
    "core.gitproxy\n/srv/w/proxy.sh for example.com",
    "file:.git/config",
    "gpg.ssh.defaultkeycommand\n/srv/w/key.sh",
    "file:.git/config",
    "trailer.sign.command\n/srv/w/trailer.sh",
    "file:.git/config",
    "trailer.see.cmd\n/srv/w/see.sh",
    "file:.git/config",
    "alias.st\n!/srv/w/alias.sh",
    "file:.git/config",
    "alias.lg\nlog -- src/main.ts",
    // A quoted word that a shell runs again, and the path after an `=`.
    "file:.git/config",
    "core.fsmonitor\nsh -c 'exec /srv/w/inner.sh --fast'",
    "file:.git/config",
    "core.sshcommand\nssh -oProxyCommand=/srv/w/hop.sh",
    // More keys that run a command, and an `ext::` address.
    "file:.git/config",
    "core.alternaterefscommand\n/srv/w/refs.sh",
    "file:.git/config",
    "imap.tunnel\n/srv/w/tunnel.sh",
    "file:.git/config",
    "instaweb.httpd\n/srv/w/httpd",
    "file:.git/config",
    "sendemail.work.sendmailcmd\n/srv/w/mail.sh",
    "file:.git/config",
    "svn.authorsprog\n/srv/w/authors.sh",
    "file:.git/config",
    "remote.origin.url\next::/srv/w/remote.sh %S",
    "file:.git/config",
    "url.ext::/srv/w/Rewrite.sh %G.insteadof\nmine:",
    "file:.git/config",
    "remote.origin.pushurl\nhttps://example.com/repo.git",
    // A remote that names a local repository, also through an `insteadOf`.
    "file:.git/config",
    "remote.lib.url\n../lib.git",
    "file:.git/config",
    "remote.lib.pushurl\nfile://localhost/srv/a%20b.git",
    "file:.git/config",
    "branch.main.pushremote\nmine:x.git",
    "file:.git/config",
    "url./srv/mirror/.insteadof\nmine:",
    "file:.git/config",
    "remote.gh.url\ngit@github.com:org/repo.git",
    "file:.git/config",
    "remote.home.url\n~/repos/x.git",
    // Git decodes a `file://` address before it finds the `/` of the path.
    "file:.git/config",
    "remote.pct.url\nfile://%2Fsrv%2Fp.git",
    "command line:",
    "core.fsmonitor\nfalse",
    "",
  ].join("\0")
  const paths = configPaths(text, "/home/user")
  expect({ ...paths, programs: allPaths(paths).toSorted() }).toEqual({
    files: [
      ".git/config",
      ".git/../../inc/a.cfg",
      ".git/../../inc/b.cfg",
      "/home/user/more.cfg",
      "/etc/shared.cfg",
    ],
    hooks: ["../hooks", "/home/user/hooks"],
    programs: [
      "/srv/tools/monitor.sh",
      // The words of a quoted word count too: a word with no file is harmless.
      "/opt/my",
      "tools/ssh",
      "/opt/my tools/ssh",
      "./tools/conv",
      "!./pager",
      "./pager",
      "/home/user/bin/edit",
      "~/bin/edit",
      "/srv/w/fsmon.sh",
      "/srv/w/after.sh",
      "!/srv/w/helper.sh",
      "/srv/w/helper.sh",
      "/srv/w/my",
      "/srv/w/my clean.sh",
      "/srv/w/ssh.sh",
      "UserKnownHostsFile=/dev/null",
      "UserKnownHostsFile",
      "/dev/null",
      "/srv/w/tee.sh",
      "/srv/w/sub.sh",
      "/srv/w/upload.sh",
      "/srv/w/receive.sh",
      "/srv/w/proxy.sh",
      "/srv/w/key.sh",
      "/srv/w/trailer.sh",
      "/srv/w/see.sh",
      "!/srv/w/alias.sh",
      "/srv/w/alias.sh",
      "/srv/w/inner.sh",
      "exec /srv/w/inner.sh --fast",
      "-oProxyCommand=/srv/w/hop.sh",
      "/srv/w/hop.sh",
      "/srv/w/refs.sh",
      "/srv/w/tunnel.sh",
      "/srv/w/httpd",
      "/srv/w/mail.sh",
      "/srv/w/authors.sh",
      "/srv/w/remote.sh",
      "/srv/w/Rewrite.sh",
      // An alias with no `!` runs git, and the path it names counts too.
      "src/main.ts",
      // Each word after a program that is not a data program may be a file
      // it runs, and so may each word of a quoted script name.
      "clean.sh",
      "example.com",
      "for",
      "get",
      "key",
    ].toSorted(),
    asks: expect.any(Array),
    tools: new Map(),
    unsafe: false,
    commands: true,
    keys: expect.any(Map),
    remotes: [
      "../lib.git",
      "/srv/a b.git",
      "/srv/mirror/x.git",
      "/home/user/repos/x.git",
      "/srv/p.git",
      "/srv/mirror/",
    ],
    legacy: new Map(),
  })
  // Each command but the one of git-lfs is a shell setting.
  expect(paths.asks.map(({ key }) => key)).toEqual([
    "core.fsmonitor",
    "core.sshcommand",
    "diff.pdf.textconv",
    "credential.helper",
    "core.pager",
    "core.editor",
    "core.fsmonitor",
    "core.fsmonitor",
    "credential.helper",
    "filter.x.clean",
    "core.sshcommand",
    "core.pager",
    "remote.origin.uploadpack",
    "remote.origin.receivepack",
    "core.gitproxy",
    "gpg.ssh.defaultkeycommand",
    "trailer.sign.command",
    "trailer.see.cmd",
    "alias.st",
    "alias.lg",
    "core.fsmonitor",
    "core.sshcommand",
    "core.alternaterefscommand",
    "imap.tunnel",
    "instaweb.httpd",
    "sendemail.work.sendmailcmd",
    "svn.authorsprog",
  ])
  expect(configPaths("", "/home/user")).toEqual({
    files: [],
    hooks: [],
    programs: [],
    asks: [],
    tools: new Map(),
    unsafe: false,
    commands: false,
    keys: new Map(),
    remotes: [],
    legacy: new Map(),
  })
})

// Bug: git expands `~name/` and `%(prefix)/` in an include path and in
// `core.hooksPath`, and strips a leading `:(optional)`, where the rule
// checked a relative path that is not there.
test("a config path that the rule cannot read is unsafe", () => {
  const unsafe = (key: string, value: string) =>
    configPaths(["file:.git/config", `${key}\n${value}`, ""].join("\0"), "/h")
      .unsafe
  const cases = [
    ["remote.origin.url", "ext::/srv/w/my% remote.sh"],
    ["remote.origin.url", "file://[::1]/srv/b.git"],
    ["remote.origin.url", "file:///srv/a%00b.git"],
    // A file that git includes only when a condition holds.
    ["includeIf.onbranch:main.path", "/srv/w/branch.cfg"],
    ["includeIf.hasconfig:remote.*.url:https://example.com/**.path", "r.cfg"],
    ["includeIf.gitdir:~/work/.path", "/srv/w/work.cfg"],
    // A path that git expands from the home of a user or its own folder.
    ["include.path", "~bob/more.cfg"],
    ["include.path", "%(prefix)/etc/more.cfg"],
    ["core.hooksPath", "~bob/hooks"],
    ["core.hooksPath", "%(prefix)/hooks"],
    ["core.hooksPath", ":(optional)hooks"],
    ["core.hooksPath", ":(optional)~root/hooks"],
    ["include.path", ":(optional)more.cfg"],
    // Git runs `git credential-foo/x`, which reads `./git-credential-foo/x`.
    ["credential.helper", "foo/x"],
  ]
  for (const [key, value] of cases) {
    expect({ key, value, unsafe: unsafe(key ?? "", value ?? "") }).toEqual({
      key,
      value,
      unsafe: true,
    })
  }
  // A plain `~/` is safe.
  expect(unsafe("core.editor", "~/bin/edit")).toBe(false)
  expect(unsafe("include.path", "~/more.cfg")).toBe(false)
  expect(unsafe("core.hooksPath", "~/hooks")).toBe(false)
  // A config holds a command when a key that git runs has a value. Each
  // alias counts, and a switch value of `core.fsmonitor` does not.
  const commands = (key: string, value: string) =>
    configPaths(["file:.git/config", `${key}\n${value}`, ""].join("\0"), "/h")
      .commands
  expect(commands("core.fsmonitor", 'set -- {.,}{.,}; cd "$1"; sh x')).toBe(
    true,
  )
  expect(commands("alias.st", "!sh x")).toBe(true)
  expect(commands("alias.st", "status")).toBe(true)
  expect(commands("core.fsmonitor", "true")).toBe(false)
  expect(commands("remote.origin.url", "ext::sh x")).toBe(true)
  expect(commands("url.ext::sh x.insteadOf", "lib")).toBe(true)
  // A base that is the start of `ext::` makes an address from two parts.
  expect(commands("url.ext.insteadOf", "QQ")).toBe(true)
  expect(unsafe("url.e.pushInsteadOf", "QQ")).toBe(true)
  expect(unsafe("url..insteadOf", "QQ")).toBe(true)
  // An allow of the `ext` transport lets an `ext::` address of any key run.
  expect(unsafe("protocol.ext.allow", "always")).toBe(true)
  expect(unsafe("protocol.ext.allow", "user")).toBe(true)
  expect(unsafe("protocol.ext.allow", "")).toBe(true)
  expect(unsafe("protocol.allow", "always")).toBe(true)
  expect(unsafe("protocol.ext.allow", "never")).toBe(false)
  expect(unsafe("protocol.allow", "never")).toBe(false)
  // Git runs `git-remote-<vcs>`, and a name with a `/` runs as a path.
  expect(unsafe("remote.o.vcs", "x/../../../tmp/pay.sh")).toBe(true)
  expect(unsafe("REMOTE.Ox.VCS", "x/y")).toBe(true)
  expect(unsafe("Remote.MiXed.Vcs", "x/y")).toBe(true)
  expect(unsafe("remote.o.vcs", "hg")).toBe(false)
  expect(commands("core.worktree", "../../../sub")).toBe(false)
})

// Bug: the rule did not read `hook.<name>.command` (git runs it as a hook)
// or the hook of `git gc`, nor the path after an option letter
// (`env -S/srv/x`), so git ran a script that another user could write.
test("a hook of the config, a path after an option letter, and a quoted script count", () => {
  const programs = (key: string, value: string) => ({
    programs: allPaths(
      configPaths(
        ["file:.git/config", `${key}\n${value}`, ""].join("\0"),
        "/h",
      ),
    ),
  })
  expect(programs("hook.lint.command", "/srv/w/lint.sh").programs).toEqual([
    "/srv/w/lint.sh",
  ])
  expect(programs("gc.recentObjectsHook", "/srv/w/recent.sh").programs).toEqual(
    ["/srv/w/recent.sh"],
  )
  expect(programs("core.sshcommand", "ssh -F/srv/w/conf").programs).toContain(
    "/srv/w/conf",
  )
  expect(programs("core.editor", "env -vS/srv/w/edit").programs).toContain(
    "/srv/w/edit",
  )
  expect(programs("core.editor", "env -S~/bin/edit").programs).toContain(
    "/h/bin/edit",
  )
  // Git and the shell end a word only at a space, a tab or a newline.
  expect(programs("core.fsmonitor", "/srv/w/a\u00a0b/m.sh").programs).toEqual([
    "/srv/w/a\u00a0b/m.sh",
  ])
  expect(programs("core.editor", "\u00a0lnk/run.sh").programs).toEqual([
    "\u00a0lnk/run.sh",
  ])
  // A shell ends a command at an operator in a quoted word too.
  expect(
    programs("core.editor", "sh -c 'true;/srv/w/a.sh'").programs,
  ).toContain("/srv/w/a.sh")
  // A shell that runs a word again also removes its quotes and backslashes.
  expect(
    programs("core.editor", `sh -c "'/srv/w/a'" '"/srv/w/b"' '\\/srv/w/c'`)
      .programs,
  ).toEqual(expect.arrayContaining(["/srv/w/a", "/srv/w/b", "/srv/w/c"]))
  // In double quotes, a shell keeps most backslashes.
  expect(programs("core.editor", `"\\l"/x`).programs).toContain("\\l/x")
  // A nested command keeps the thread path.
  const joined = "sh -c '/srv/w/a\\'\"\n\"'b/x'"
  expect(programs("core.editor", joined).programs).toContain("/srv/w/ab/x")
  // A nested command in quotes keeps the thread path.
  const quoted = "sh -c '\"/srv/w/a\\'\"\n\"'b/x\"'"
  expect(programs("core.editor", quoted).programs).toContain("/srv/w/ab/x")
  // A nested command keeps a later path.
  const later = "sh -c 'true #\\'\"\n\"'/srv/w/x'"
  expect(programs("core.editor", later).programs).toContain("/srv/w/x")
  // A nested word that is not a script keeps its paths.
  const piped = "!echo '#x /srv/w/x' | xargs -n1 sh"
  expect(programs("alias.x", piped).programs).toContain("/srv/w/x")
  // Each word of a nested command starts fresh.
  const fresh = "sh -c 'true \"\" #\\'\"\n\"'/srv/w/x'"
  expect(programs("core.editor", fresh).programs).toContain("/srv/w/x")
  const alias = programs("alias.x", "!sh -c './bin/x --fast'")
  expect(alias.programs).toContain("./bin/x")
})

// Bug: a repository that uses git-lfs or git-crypt could not start a
// thread, as its config holds the commands that these tools write.
test("each known tool value passes", () => {
  const read = (key: string, value: string) =>
    configPaths(
      ["file:/r/.git/config", `${key}\n${value}`, ""].join("\0"),
      "/h",
    )
  const crypt = "/usr/local/bin/git-crypt"
  const known: [string, string, string[]][] = [
    ["filter.lfs.clean", "git-lfs clean -- %f", []],
    ["filter.lfs.smudge", "git-lfs smudge -- %f", []],
    ["filter.lfs.smudge", "git-lfs smudge --skip -- %f", []],
    ["filter.lfs.process", "git-lfs filter-process", []],
    ["filter.lfs.process", "git-lfs filter-process --skip", []],
    ["filter.LFS.clean", "git-lfs clean -- %f", []],
    ["filter.git-crypt.smudge", `"${crypt}" smudge`, [crypt]],
    ["filter.git-crypt.clean", `"${crypt}" clean`, [crypt]],
    ["diff.git-crypt.textconv", `"${crypt}" diff`, [crypt]],
    [
      "filter.git-crypt-a_1.smudge",
      `"${crypt}" smudge --key-name=a_1`,
      [crypt],
    ],
    ["filter.git-crypt-a.clean", `"${crypt}" clean --key-name=a`, [crypt]],
    ["diff.git-crypt-a.textconv", `"${crypt}" diff --key-name=a`, [crypt]],
    // The path is one word, as the shell reads it.
    [
      "filter.git-crypt.clean",
      `"/opt/my tools/git-crypt" clean`,
      ["/opt/my tools/git-crypt"],
    ],
    [
      "filter.git-crypt.clean",
      String.raw`"/opt/a\"b/git-crypt" clean`,
      ['/opt/a"b/git-crypt'],
    ],
    [
      "filter.git-crypt.clean",
      String.raw`/opt/my\ tools/git-crypt clean`,
      ["/opt/my tools/git-crypt"],
    ],
  ]
  trusting(() => {
    for (const [key, value, programs] of known) {
      const { asks, unsafe, commands, ...paths } = read(key, value)
      expect({
        key,
        value,
        programs: paths.programs,
        asks,
        unsafe,
        commands,
      }).toEqual({
        key,
        value,
        programs,
        asks: [],
        unsafe: false,
        commands: true,
      })
    }
    // The path of git-crypt is absolute.
    for (const value of ["~/bin/git-crypt clean", `"~/bin/git-crypt" clean`]) {
      const key = "filter.git-crypt.clean"
      expect(read(key, value).asks).toEqual([
        expect.objectContaining({ key, file: "/r/.git/config", value }),
      ])
    }
  })
  // Git reads a boolean or a whole number of `core.fsmonitor` as a switch.
  for (const value of ["true", "false", "YES", "off", "0", "1"]) {
    const { asks, commands, programs } = read("core.fsmonitor", value)
    expect({ value, asks, commands, programs }).toEqual({
      value,
      asks: [],
      commands: false,
      programs: [],
    })
  }
})

// Bug: a repository config command that is not one of the known tool shapes
// let a thread start.
test("each other command is a shell setting", () => {
  const read = (key: string, value: string) =>
    configPaths(
      ["file:/r/.git/config", `${key}\n${value}`, ""].join("\0"),
      "/h",
    )
  const crypt = '"/usr/local/bin/git-crypt"'
  const cases = [
    ["core.fsmonitor", "$HOME/bin/monitor.sh"],
    ["core.fsmonitor", "sh -c 'exec ${TOOLS}/monitor.sh'"],
    ["core.pager", 'sh -c "`printf /srv/w/pager.sh`"'],
    ["core.editor", "~bob/bin/edit"],
    ["core.editor", "python3 ~bob"],
    ["core.fsmonitor", "PATH=/a:~bob/bin x"],
    ["core.fsmonitor", "sh${IFS}monitor.sh"],
    ["core.fsmonitor", "/srv/w/mon\\\nitor.sh"],
    ["alias.st", "!$PWD/../st.sh"],
    ["core.editor", "$(printf x)"],
    ["core.pager", "sh -c 'exec `printf x`'"],
    ["alias.x", "!$'x\\x2fy'"],
    ["alias.x", "!x${PWD%${PWD#?}}y"],
    ["alias.x", "!x${PWD:0:1}y"],
    ["alias.x", "!printf -v p 'x\\57y'; $p"],
    ["core.pager", "less $LESSOPTS"],
    ["alias.x", "!set -- ~; x$1"],
    ["alias.x", '!set -- ~; "x$@"'],
    ["core.editor", "set -- ~; x$1"],
    ["diff.external", "set -- ~; x$1"],
    ["diff.external", "$1"],
    ["diff.d.command", "$1"],
    ["credential.helper", '!f() { test "$1" = get; }; f'],
    ["alias.st", "!git status $1"],
    ["core.fsmonitor", "%(prefix)/bin/monitor"],
    ["core.fsmonitor", ":(optional)%(prefix)/bin/monitor"],
    ["gpg.program", "%(prefix)/bin/gpg"],
    ["core.fsmonitor", "sh /tm?/w/monitor.sh"],
    ["core.fsmonitor", "sh .{.,}/.{.,}/w/monitor.sh"],
    ["core.fsmonitor", "cd .?; sh w/monitor.sh"],
    // Plain words: each shell character, quote and tilde of the rule.
    ["filter.lfs.clean", "git-lfs clean -- %f; true"],
    ["filter.lfs.clean", "git-lfs clean -- %f&"],
    ["filter.lfs.clean", "git-lfs clean -- %f | cat"],
    ["filter.lfs.clean", "(git-lfs clean -- %f)"],
    ["filter.lfs.clean", "git-lfs clean -- %f <x"],
    ["filter.lfs.clean", "git-lfs clean -- %f >x"],
    ["filter.lfs.clean", "git-lfs clean -- *"],
    ["filter.lfs.clean", "git-lfs clean -- [a]"],
    ["filter.lfs.clean", "git-lfs clean -- {a,b}"],
    ["filter.lfs.clean", "git-lfs clean -- %f #x"],
    ["filter.lfs.clean", "git-lfs clean -- ~x"],
    ["filter.lfs.clean", "git-lfs clean -- x~/y"],
    ["filter.lfs.clean", "git-lfs clean -- %f \\"],
    ["filter.lfs.clean", "git-lfs clean -- %f\r"],
    ["filter.git-crypt.clean", '"/usr/local/bin/git-crypt clean'],
    ["filter.git-crypt.clean", "'/usr/local/bin/git-crypt clean"],
    // The program of a tool, under a key that the tool writes.
    ["filter.x.clean", "sh"],
    ["filter.x.smudge", "sh %f"],
    ["filter.x.process", "cat"],
    ["diff.x.textconv", "sh"],
    ["diff.x.textconv", "git-lfs clean -- %f"],
    ["merge.x.driver", "git-lfs clean -- %f"],
    ["core.fsmonitor", "git-lfs clean -- %f"],
    ["filter.x.process", `${crypt} smudge`],
    ["filter.lfs.clean", "/usr/local/bin/git-lfs clean -- %f"],
    ["filter.lfs.clean", "git-lfs2 clean -- %f"],
    ["filter.git-crypt.clean", "git-crypt clean"],
    ["filter.git-crypt.clean", '"/usr/local/bin/git-crypt2" clean'],
    ["filter.git-crypt.clean", '"/opt/%f/git-crypt" clean'],
    ["filter.git-crypt.clean", "%(prefix)/bin/git-crypt clean"],
    ["filter.lfs.clean", ":(optional)git-lfs clean -- %f"],
    ["filter.lfs.clean", "!git-lfs clean -- %f"],
    ["filter.lfs.clean", "git-lfs"],
    // The word after the program, and each word after it.
    ["filter.lfs.clean", "git-lfs smudge -- %f"],
    ["filter.lfs.process", "git-lfs clean -- %f"],
    ["filter.lfs.clean", "git-lfs pull"],
    ["filter.lfs.clean", 'git-lfs "clean" -- %f'],
    ["filter.lfs.clean", "git-lfs clean -- %f x"],
    ["filter.lfs.clean", 'git-lfs clean -- "%f"'],
    ["filter.lfs.clean", "git-lfs clean -- %F"],
    ["filter.git-crypt.smudge", `${crypt} clean`],
    ["diff.git-crypt.textconv", `${crypt} smudge`],
    ["filter.git-crypt.clean", `${crypt} clean %f`],
    ["filter.git-crypt.clean", `${crypt} clean --key-name a`],
    ["filter.git-crypt.clean", `${crypt} clean --key-name=a/b`],
    ["filter.git-crypt.clean", `${crypt} clean --key-name=`],
    ["filter.git-crypt.clean", `${crypt} clean --key-name=a --key-name=a.b`],
    // Each alias, a command of a submodule update, and each helper.
    ["alias.st", "status"],
    ["alias.lg", "log -- src/main.ts"],
    ["submodule.lib.update", "!git-lfs clean -- %f"],
    ["credential.helper", "osxkeychain"],
    ["credential.helper", "cache"],
    ["core.sshcommand", "ssh -oProxyCommand=helper"],
  ]
  trusting(() => {
    for (const [key = "", value = ""] of cases) {
      const { asks, unsafe, commands } = read(key, value)
      expect({ key, value, asks, unsafe, commands }).toEqual({
        key,
        value,
        asks: [expect.objectContaining({ key, file: "/r/.git/config", value })],
        unsafe: false,
        commands: true,
      })
    }
  })
  // A submodule update with no `!` runs no command.
  expect(read("submodule.lib.update", "rebase").asks).toEqual([])
})

/** Each path of a config check: its programs, then the paths of its asks. */
function allPaths(paths: ReturnType<typeof configPaths>): string[] {
  return [...paths.programs, ...paths.asks.flatMap((one) => one.paths)]
}

/** The config of `/r` with the one setting `key` = `value`. */
function readOne(key: string, value: string) {
  return configPaths(
    ["file:/r/.git/config", `${key}\n${value}`, ""].join("\0"),
    "/h",
  )
}

// Bug: the check did not count these keys as commands.
test("the lfs keys count as shell settings", () => {
  for (const key of [
    "lfs.extension.x.clean",
    "lfs.extension.x.smudge",
    "lfs.customtransfer.x.path",
  ]) {
    const value = "/usr/local/bin/tool %f"
    const { asks, commands } = readOne(key, value)
    expect({ key, asks, commands }).toEqual({
      key,
      asks: [expect.objectContaining({ key, file: "/r/.git/config", value })],
      commands: true,
    })
  }
})

// Bug: the check read this value of `core.fsmonitor` as a switch.
test("a large fsmonitor number is a command", () => {
  for (const value of ["2147483648", "08", "-08"]) {
    const { asks, commands } = readOne("core.fsmonitor", value)
    expect({ value, asks, commands }).toEqual({
      value,
      asks: [
        expect.objectContaining({
          key: "core.fsmonitor",
          file: "/r/.git/config",
          value,
        }),
      ],
      commands: true,
    })
  }
  const { asks, commands } = readOne("core.fsmonitor", "-0")
  expect({ asks, commands }).toEqual({ asks: [], commands: false })
})

/** The module of the trusted tools, as the config check imports it. */
const TOOLS_PATH = join(import.meta.dir, "..", "system", "tools.ts")
const realTools = { ...tools }

/**
 * Runs `check` with each absolute path as a trusted file (`trustedFile`):
 * a fixed text names programs that are not on the disk.
 */
function trusting(check: () => void) {
  void mock.module(TOOLS_PATH, () => ({
    ...realTools,
    trustedFile: (path: string) => (path.startsWith("/") ? path : null),
  }))
  try {
    check()
  } finally {
    void mock.module(TOOLS_PATH, () => realTools)
  }
}

// Bug: the check took a git-crypt program in any folder.
test("a git-crypt program inside a git folder is refused", () => {
  const folder = mkdtempSync(join(tmpdir(), "git-config-"))
  try {
    const program = join(folder, ".git", "git-crypt")
    mkdirSync(join(folder, ".git"))
    writeFileSync(program, "#!/bin/sh\n", { mode: 0o755 })
    const key = "filter.git-crypt.clean"
    const value = `"${program}" clean`
    const { asks, commands } = readOne(key, value)
    expect({ asks, commands }).toEqual({
      asks: [expect.objectContaining({ key, file: "/r/.git/config", value })],
      commands: true,
    })
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

// Bug: the check took a first word that is not a path as the git-crypt
// program.
test("an assignment word as the program is a shell setting", () => {
  trusting(() => {
    const key = "filter.git-crypt.clean"
    const value = "NAME=/usr/local/bin/git-crypt clean"
    const { asks, commands } = readOne(key, value)
    expect({ asks, commands }).toEqual({
      asks: [expect.objectContaining({ key, file: "/r/.git/config", value })],
      commands: true,
    })
  })
})

// Bug: the rule read a search path list as one path, so it missed a folder
// in the list.
test("each folder of a search path counts", () => {
  const paths = (value: string) =>
    configPaths(
      ["file:.git/config", `core.editor\n${value}`, ""].join("\0"),
      "/h",
    )
  expect(allPaths(paths("PATH=/usr/bin:/srv/w edit"))).toContain("/srv/w")
  expect(paths("PATH=/usr/bin:bin edit").asks).toHaveLength(1)
})

// Bug: the rule split each command value as a shell does, but git runs some
// keys with no shell, so git ran a path that the rule did not read.
test("a value that git runs with no shell counts as git splits it", () => {
  const cases = [
    ["gpg.program", "/srv/a b/gpg", "/srv/a b/gpg"],
    ["core.gitproxy", "/srv/a;b/proxy for example.com", "/srv/a;b/proxy"],
    ["gpg.ssh.defaultKeyCommand", '"/srv/a b"/c;d/key -L', "/srv/a b/c;d/key"],
  ]
  for (const [key, value, path] of cases) {
    const text = ["file:.git/config", `${key}\n${value}`, ""].join("\0")
    expect(allPaths(configPaths(text, "/h"))).toContain(path ?? "")
  }
})

// Bug: the rule read the alias of a git in the command with its mark, so it
// missed the path that the inner git ran.
test("a git in the command drops the mark of its own alias", () => {
  const value = "git -c alias.y=!/srv/w/a y"
  const text = ["file:.git/config", `core.editor\n${value}`, ""].join("\0")
  expect(allPaths(configPaths(text, "/h"))).toContain("/srv/w/a")
})

// Bug: the rule read each path that starts with a `~` as a path of the home
// folder, but a shell does not expand a quoted `~`.
test("a home path that a shell keeps as it is counts from the work tree", () => {
  const value = "~'/a'"
  const text = ["file:.git/config", `core.editor\n${value}`, ""].join("\0")
  expect(allPaths(configPaths(text, "/h"))).toContain("~/a")
})

// Bug: the rule read a credential helper with no mark as the path it names,
// but git runs it as a command of its own, from another path.
test("a credential helper counts as the command that git runs", () => {
  const text = ["file:.git/config", "credential.helper\nlnk/a", ""].join("\0")
  expect(allPaths(configPaths(text, "/h"))).toContain("git-credential-lnk/a")
})

// Git runs a placeholder in the program place as the file of the work tree
// that it names, so no approval can take it. A placeholder after the
// program is the data of the command.
test("a placeholder as the program blocks a shell setting", () => {
  const ask = (key: string, value: string) => readOne(key, value).asks[0]
  expect(ask("filter.x.clean", "%f")).toMatchObject({
    blocked: true,
    placeholders: ["%f"],
  })
  expect(ask("merge.x.driver", "true; %A")).toMatchObject({ blocked: true })
  expect(ask("filter.x.clean", "env A=1 %f")).toMatchObject({ blocked: true })
  expect(ask("filter.x.clean", "sh ./clean.sh %f")).toMatchObject({
    blocked: false,
    placeholders: ["%f"],
    paths: ["./clean.sh"],
  })
  // `%%` is a plain `%`, and an alias has no placeholders.
  expect(ask("filter.x.clean", "%%f")).toMatchObject({ blocked: false })
  expect(ask("alias.x", "!%f")).toMatchObject({
    blocked: false,
    placeholders: [],
  })
})

// Each case is a way a thread could make an approved text run new code
// (the security review of the approval).
test("a shell setting that moves or feeds a placeholder to a shell is blocked", () => {
  const ask = (key: string, value: string) => readOne(key, value).asks[0]
  // The script of an interpreter is a run path, with or without a `/`.
  expect(ask("alias.x", "!sh run.sh")).toMatchObject({
    blocked: false,
    paths: ["run.sh"],
    runs: ["run.sh"],
  })
  expect(ask("alias.x", "!python3 -m tools.lint")).toMatchObject({
    blocked: false,
    paths: ["tools/lint.py", "tools/lint"],
  })
  // A `cd` or a `-C` makes each later path resolve from another folder.
  expect(ask("alias.x", "!cd tools && ./run")).toMatchObject({ blocked: true })
  expect(ask("alias.x", "!git -C tools log")).toMatchObject({ blocked: true })
  // A placeholder an interpreter reads is code from the work tree.
  expect(ask("filter.x.clean", "sh %f")).toMatchObject({ blocked: true })
  expect(ask("filter.x.clean", "sh < %f")).toMatchObject({ blocked: true })
  // git adds the file to a textconv command.
  expect(ask("diff.x.textconv", "sh")).toMatchObject({ blocked: true })
  expect(ask("diff.x.textconv", "cat")).toMatchObject({ blocked: false })
})

// The second security review: ways past the first reader.
test("a wrapper, an option or a pipe does not hide what a shell setting runs", () => {
  const ask = (key: string, value: string) => readOne(key, value).asks[0]
  // A wrapper runs the command in its later words.
  for (const value of [
    "!env LANG=C sh run.sh",
    "!nice -n 5 sh run.sh",
    "!timeout 5 sh run.sh",
    "!exec -a x sh run.sh",
    "!busybox sh run.sh",
  ]) {
    expect(ask("alias.x", value)).toMatchObject({ blocked: false })
    expect(ask("alias.x", value)?.runs).toContain("run.sh")
  }
  expect(ask("filter.x.clean", "nice %f")).toMatchObject({ blocked: true })
  expect(ask("merge.x.driver", "timeout 9 %A")).toMatchObject({
    blocked: true,
  })
  // An option can take the next word, so each later word may be the script.
  expect(ask("alias.x", "!bash -o pipefail run.sh")?.runs).toContain("run.sh")
  expect(ask("alias.x", "!sh 0<run.sh")?.runs).toContain("run.sh")
  // Code from a pipe, from a variable or from a command's input.
  for (const value of [
    "!cat run.sh | sh",
    "!echo run.sh | xargs sh",
    '!f=run.sh; sh "$f"',
    "!sudo -u me sh run.sh",
    "!perl -Ilib x.pl",
    '!sh -c "cd sub; ./run"',
  ]) {
    expect(ask("alias.x", value)).toMatchObject({ blocked: true })
  }
  expect(ask("filter.x.clean", "sh -c 'sh \"$1\"' _ %f")).toMatchObject({
    blocked: true,
  })
  // A tool that reads code from the folder where it runs.
  expect(ask("alias.x", "!make lint")).toMatchObject({ cwdCode: true })
  expect(ask("alias.x", "!python3 -c 'import json'")).toMatchObject({
    cwdCode: true,
  })
  // Plain aliases stay open to an approval.
  for (const value of [
    '!f() { git log "$@"; }; f',
    "!exec git log -- src/main.ts",
    "!git log | awk -F: '{print $1}'",
    "!sh -c 'git log | less'",
  ]) {
    expect(ask("alias.x", value)).toMatchObject({
      blocked: false,
      cwdCode: false,
    })
  }
})

// The rule is an allow list: only a data program reads its words as data
// (the second security review of the approval).
test("each word of a program that is not a data program may be a file it runs", () => {
  const ask = (key: string, value: string) => readOne(key, value).asks[0]
  const runs = (value: string) => ask("alias.x", value)?.runs ?? []
  // A program the rule does not know can run a file that any word names.
  expect(runs("!vim -S session.vim")).toContain("session.vim")
  expect(runs("!ssh -F ssh.cfg host")).toContain("ssh.cfg")
  expect(runs('!sqlite3 db ".read x.sql"')).toContain("x.sql")
  expect(runs("!tool --config=tool.cfg")).toContain("tool.cfg")
  expect(runs('!sh < "a b.sh"')).toContain("a b.sh")
  expect(runs('!sh -c -- "sh run.sh"')).toContain("run.sh")
  expect(runs('!echo "x\\"" ; sh run.sh')).toContain("run.sh")
  expect(runs("!awk -f prog.awk")).toContain("prog.awk")
  expect(runs("!less --lesskey-src=keys")).toContain("keys")
  // A home path runs as the home path git and the shell read.
  expect(runs("!sh ~/run.sh")).toContain("/h/run.sh")
  // A data program reads its words as data.
  expect(runs("!git log -- src/main.ts | grep -v -f skip")).toEqual([])
  // Each of these runs a command or a file the rule cannot see.
  for (const value of [
    "!BASH_ENV=env.sh bash -c true",
    "!PYTHONPATH=lib python3 x.py",
    "!env NODE_OPTIONS=--require=./x node y.js",
    "!PAGER=./pager.sh git log",
    "!git -c core.pager='sh run.sh' log",
    "!git --exec-path=. status",
    "!git rebase -x 'sh run.sh' main",
    "!git submodule foreach sh run.sh",
    "!diff <(cat a) b",
    "!cat <<x",
    "!sh run*.sh",
    "!sh x{,}.sh",
    "!sh ~root/run.sh",
    "!bash --rcfile rc.sh",
    "!awk 'BEGIN { system(\"sh run.sh\") }'",
    "!sed 's/x/sh run.sh/e' a",
    "!rg --pre ./pre.sh x",
    "!git log $(cat a)",
    "!sh $1",
    // The third security review and code review of the approval.
    "!sed --expression='1e touch x' f",
    "!sed -e'1e id' f",
    "!sed '/x/e id' f",
    "!sed '1~2e id' f",
    "!sed 's/x/y/w out' f",
    "!awk --source='BEGIN{system(\"id\")}'",
    "!sort --compress-prog=./z f",
    "!sort -o out f",
    "!git rebase --exe=./x main",
    "!git fetch --upload-pac=./x",
    "!git --namespace foo rebase -x ./x",
    "!git clone --template=tpl ../a b",
    "!git clone --config core.hooksPath=hooks ../a b",
    "!git remote-ext x 'sh -c id'",
    "!git show HEAD:x.awk | awk -f - data",
    "!export PATH=bin:/usr/bin; git status",
    "!export GIT_DIR=vendor/x/.git; git log",
    "!LESS=-kkeys git log",
    "!cat tools/pre-commit > .git/hooks/pre-commit",
    "!git show HEAD:hook | tee .git/hooks/pre-commit",
    "!hash -p ./x git; git log",
  ]) {
    expect({ value, ...ask("alias.x", value) }).toMatchObject({
      value,
      blocked: true,
    })
  }
  // An alias with no `!` runs git.
  for (const value of [
    "rebase -x make",
    "rebase -i --exec 'make test'",
    "bisect run make",
    "submodule foreach make",
    "difftool -x 'make diff'",
    "-c core.hooksPath=hooks commit",
  ]) {
    expect({ value, ...ask("alias.x", value) }).toMatchObject({
      value,
      blocked: true,
    })
  }
  // A program the rule does not know can run a later word as a command.
  for (const value of ["!op run -- npm test", "!dotenv -- make build"]) {
    expect({ value, ...ask("alias.x", value) }).toMatchObject({
      value,
      cwdCode: true,
    })
  }
  expect(ask("alias.x", "!env -P bin make")).toMatchObject({ cwdCode: true })
  // The fourth review of the approval: no approval takes these.
  for (const value of [
    "!git config core.hooksPath h && git commit -m x",
    "!git checkout-index --prefix=.git/hooks/ -- hk",
    "!git diff --output=.git/hooks/pre-commit",
    "!git instaweb --httpd=./x",
    "fetch ../a\n--upload-pack=./x",
    "fetch ../a # --upload-pack=./x",
    "!awk -v n=1 'BEGIN{system(\"./x\")}'",
    "!awk -F , '{system(\"./x\")}' f",
    "!sed -l 5 's/x/y/w out' f",
    "!sed -i '$r tools/payload' .git/hooks/pre-commit",
    "!sed '/x/Ie ./x' f",
    "!sed '\\%x%e ./x' f",
    "!sed -n '1wout' f",
    "!printf -v PATH %s .:/usr/bin; git log",
    "!git show HEAD:p | { read PATH; git log; }",
    "!GIT_DIR+=vendor/x/.git git log",
    "!cat tools/hook 1<> .git/hooks/pre-commit",
    "!git show HEAD:h | uniq - .git/hooks/pre-commit",
    "!git show HEAD:h | tee -- -/../.git/hooks/pre-commit",
    "!git log -1 >|notes.txt",
    "!git log -1 >&.git/hooks/x",
    "!git log > 2",
    "!bash -c -e 'f=run; sh ./$f.sh'",
    // The fifth review.
    "!gsed 's/[/]/g;s/e;/x/p' notes.txt",
    "!sed 's/[/]/g/w ./p' f",
    "!bash -c \"test -v 'a[\\$(sh n)]'\"",
    "!test -v 'a[$(sh n)]'",
    "!let 'a[$(sh n)]=1'",
    "!less --lesskey-content='#env'",
    "!sed -ie p file",
    "!awk -Wexec=./x.awk",
    "!zsh --emulate sh -c 'cat notes > .git/hooks/pre-commit'",
    "!git remote add t ../m.git && git push t",
    "bisect view git/../evil",
    // The sixth review.
    "!git mv tools/h .git/hooks/pre-commit",
    "mv tools/h .git/hooks/pre-commit",
    "!rg TODO *",
    "!git grep -e TODO *",
    "!gsed -n 1p *",
    "!*",
    "!declare 'a[$(sh n)]=1'",
    "!(( 'a[$(sh n)]' ))",
    "!a['$(sh n)']=1",
    "!test -- != -- -o -v 'a[$(sh n)]'",
    "!shift 'a[$(sh n)]'",
    "!local PATH",
    "!arch -arm64 -d cat ./evil",
    '!f() { git grep -e TODO "$@"; }; f -Osh',
    // The seventh review.
    "!rg -e -- *",
    "!git grep -e -- *",
    "!timeout -- 5 rg TODO *",
    "!git log -- * >/dev/null; (( _ ))",
    "!git log -- src/* >/dev/null; b[_]=1",
    "!bash -c 'git grep -e TODO \"$@\"' x -Osh",
    "!sh -c 'awk \"$1\" /dev/null' _ 'BEGIN{system(\"./x\")}'",
    "!bash -c 'a.b() { git grep \"$@\"; }; a.b -Osh'",
    "!bash -c 'f() { git grep \"$@\"; }; coproc f -Osh'",
    "!git --bare log -p -1",
    "rebase -s ../x side",
    "!git cherry-pick --strategy=../x side",
    "!git difftool -y --tool=../x",
    "!zsh -f -c \"echo x(e:'source notes':)\"",
    "!env -i bash -c 'rg TODO'",
    "!env - git log",
    "!env -u PATH git log",
    "!exec -c bash -c 'rg TODO'",
    "!env -iu cat ./evil",
    "!git show HEAD:pack.tar | tar -x && git commit -m x",
    "!ln -s ../../tools/h .git/hooks/post-commit && git commit -m x",
    "!cp tools/h .GIT/hooks/pre-commit",
    "!env --ch=sub sh x.sh",
    "!declare -i x=_",
    // The eighth review.
    "!git rebase -Xours -s ./x",
    "!git merge -Xtheirs -s ./x main",
    '!for PATH in ""; do git log; done',
    "!env -vC sub sh x.sh",
    "!env --c sub sh x.sh",
    // The ninth review.
    "!git rebase -m -s ./x",
    "!git cherry-pick -x --strategy ./x HEAD",
    "!compgen -W '$(sh tools/x)' a",
    "!git show HEAD:notes | m4",
    "!git show HEAD:notes | ed -s",
    "!awk 'BEGIN{system(\"sh x\")}' -f /dev/null",
    "!sed '1w m3' -f /dev/null f",
    "!awk src/* f",
    // The tenth review: a Mac finds a program in any case.
    "!git log | BASH",
    "!TAR xf a.tar",
    "!GIT -c alias.y='!./a' y",
    "!git mergetool --tools=../x",
    "!git show HEAD:x | vim -es",
    "worktree add .git/hooks",
    "!git worktree add .gi?/hooks",
    // The eleventh review: an address in a word hides no other part.
    '!foo "curl https://x; sudo y"',
    "!git show HEAD | vimdiff",
    // An unknown program can give a word to a shell, and vim reads data as
    // keys.
    "!hyperfine -r 1 '$(git log -1 --format=%s)'",
    "!tmux new-window 'vim $(git diff --name-only)'",
    "!exec <notes.txt; vim",
    "!git clone --mirror ../src m",
    "clone --separate-git-dir=gd ../src dst",
  ]) {
    expect({ value, ...ask("alias.x", value) }).toMatchObject({
      value,
      blocked: true,
    })
  }
  // These read code from the folder where they run.
  for (const value of [
    "!bash -c -e 'make test'",
    "!bash -c -o pipefail 'make test'",
    "!perl -E 'system \"make\"'",
    "!node --run build",
    "!ruby -S rake test",
    "!pre-commit run --all-files",
    "!pytest",
    "!Make",
    "!Rscript x.R",
    '!foo "https://x bash -c y"',
    "!PYTHON3 -c 'import foo'",
  ]) {
    expect({ value, ...ask("alias.x", value) }).toMatchObject({
      value,
      cwdCode: true,
    })
  }
  // A `#` after an escaped blank is part of a word, and each part of a word
  // of an unknown program may run.
  for (const [value, file] of <[string, string][]>[
    ["!git status \\ # ; ./evil", "./evil"],
    ["!git status a\\\n# ; ./evil", "./evil"],
    ["!op run -- awk 'BEGIN{system(\"./x\")}'", "./x"],
    ["!op run -- git -c core.pager=./x log", "./x"],
    ["push ../m.git HEAD", "../m.git"],
    ["!git push --repo=../m.git", "../m.git"],
    ["push --repo=../m.git", "../m.git"],
    ["!exec -la cat ./evil", "./evil"],
    ["!env --argv0 cat ./evil", "./evil"],
    ["!git push file:///srv/m.git HEAD", "/srv/m.git"],
    ["!git push --repo ../m.git", "../m.git"],
    ["!git push vendor/m HEAD:x", "vendor/m.git"],
    ["!node tools/run", "tools/run.js"],
    ["!awk -f lib /dev/null", "lib.awk"],
    ["!ssh -Fssh_config host", "ssh_config"],
    ["!ssh -4Fcfg host", "cfg"],
    ["!hyperfine -r 1 'tools/a\\c'", "tools/ac"],
    ["!hyperfine -r 1 'tools/a\"\"c'", "tools/ac"],
  ]) {
    expect({ value, runs: ask("alias.x", value)?.runs }).toMatchObject({
      value,
      runs: expect.arrayContaining([file]),
    })
  }
  // These stay open.
  for (const value of [
    "!git log 2>&1 | less",
    "!sed -n 's/x/y/p;/^$/d' f",
    "!awk -v n=1 '{print n}' f",
    "!bash -c -e 'git fetch'",
    "!git status # look first",
    "log --format='%h %s' -n 5",
    "!sed 's/[0-9]*$//' f",
    "!sed -n '/^[[:space:]]*$/d;s|[^/]*/||p' f",
    "!sed -n -e p f",
    "!bash --norc -c 'git status'",
    "!git remote -v",
    "!git log -- '*.ts'",
    "!git ls-files '[a-z]*'",
    "!git log --pretty='%h [%an]'",
    '!f() { git log -n "$1"; }; f',
    "!env LANG=C git log",
    "!nice -10 git gc",
    "!arch -arm64 git status",
    "!export A; local b=1; git log",
    "!sh -c 'git checkout -b \"$1\"' -",
    '!f() { [ -n "$1" ] && git checkout "$1"; }; f',
    '!git commit -m "fix crash in a.b()"',
    "!git log --grep='Foo.bar()'",
    "!for b in 1 2; do git fetch; done",
    "!open https://example.com/ftp",
    "!awk -f prog.awk f -f two.awk",
    "!timeout 5 git fetch",
    "!sed 's/a[0-9]//' f",
    "!vim -f x",
    "!git difftool --tool=vimdiff src/a.c",
    "!foo -d- x",
  ]) {
    expect({ value, ...ask("alias.x", value) }).toMatchObject({
      value,
      blocked: false,
      cwdCode: false,
    })
  }
  // Git gives the value of a trailer to its command as a last word.
  expect(ask("trailer.see.cmd", "env")).toMatchObject({ blocked: true })
  expect(ask("core.pager", "vim")).toMatchObject({ blocked: true })
  expect(ask("core.editor", "vim -f")).toMatchObject({ blocked: false })
  // An option prefix names the file the option runs.
  expect(ask("alias.x", "!less --lesskey-fil=keys")?.runs).toEqual(["keys"])
  // A comment ends at the end of its line.
  expect(
    ask("alias.x", "!git fetch origin # don't prune\n./tools/build.sh"),
  ).toMatchObject({ blocked: false, runs: ["./tools/build.sh"] })
  // A comment holds no command.
  expect(
    ask("alias.x", "!git fetch origin # don't prune\ngit gc")?.blocked,
  ).toBe(false)
  // Code after an interpreter option can load any file of the folder.
  expect(ask("alias.x", "!ruby -e 'load \"x.rb\"'")).toMatchObject({
    cwdCode: true,
  })
  // Plain aliases stay open to an approval.
  for (const value of [
    "!git log -n $1 --oneline",
    "!git log -n ${1}",
    "!LANG=C git log",
    "!PAGER=cat git log",
    "!git fetch 2>/dev/null",
    "!git clean -xdf",
    "!sed -n 's/x/y/p' a",
    "!git log > /dev/null 2>&1",
    "!LESS=FRX git log",
    "!git push -u origin main",
    "!awk -F'|' '{print $1}' f",
    "log --oneline -n 5",
  ]) {
    expect({ value, ...ask("alias.x", value) }).toMatchObject({
      value,
      blocked: false,
      cwdCode: false,
    })
  }
})
