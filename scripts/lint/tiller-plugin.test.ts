import { $ } from "bun"
// The wall around chat/: if the rule stops reporting, a chat file can import
// tiller code, and each app that imports a chat door breaks on it. The same
// rule keeps a part of a registry item to what each host has: else `shadcn
// add` gives a second host app files that do not compile. The test runs
// oxlint with the config of the repository on files in a temp folder.
import { expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, dirname, join, relative, resolve } from "node:path"

const root = resolve(import.meta.dirname, "../..")

// A temp folder that the rules take for this package, with the oxlint config
// of the repository.
async function tempPackage(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  const config = JSON.parse(
    await readFile(join(root, ".oxlintrc.json"), "utf8"),
  ) as { jsPlugins: string[] }
  config.jsPlugins = config.jsPlugins.map((plugin) =>
    plugin.startsWith(".") ? join(root, plugin) : Bun.resolveSync(plugin, root),
  )
  await writeFile(join(dir, ".oxlintrc.json"), JSON.stringify(config))
  // The rule finds the root by this name, not by the working folder.
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({ name: "@jrnxf/tiller" }),
  )
  return dir
}

/** Each finding of one rule, as `<path>:<line>`, sorted. */
async function findings(
  dir: string,
  folders: string[],
  rule: string,
): Promise<string[]> {
  const bin = join(root, "node_modules/.bin/oxlint")
  // From the folder above, as an editor opened on a parent folder does.
  const name = basename(dir)
  const paths = folders.map((p) => join(name, p))
  const out =
    await $`${bin} -c ${join(name, ".oxlintrc.json")} --format json ${paths}`
      .cwd(dirname(dir))
      .nothrow()
      .text()
  return (
    JSON.parse(out) as {
      diagnostics: {
        code: string
        filename: string
        labels: { span: { line: number } }[]
      }[]
    }
  ).diagnostics
    .filter((d) => d.code === `tiller(${rule})`)
    .map(
      (d) =>
        `${relative(dir, resolve(dirname(dir), d.filename))}:${d.labels[0]?.span.line}`,
    )
    .toSorted()
}

const inside = `import { a } from "./turns"
import type { B } from "../protocol"
export * from "../protocol/events"
import { c } from "@jrnxf/tiller/chat/protocol"
import * as React from "react"
import { join } from "node:path"
`

const fromOutside = `import { a } from "@jrnxf/tiller/chat/client"
import type { B } from "@jrnxf/tiller/chat/protocol"
import { c } from "../../runner/store/store"
import { d } from "@/api/keys"
`

const intoChat = [
  `import { a } from "../../chat/client/run-stream"`,
  `import type { B } from "../../chat/protocol"`,
  `export * from "../../chat/client"`,
  `import { c } from "@/chat/client/turns"`,
]

// The registry of the temp folder: the part imports what its item lists.
const registry = {
  items: [
    {
      name: "chat-a",
      dependencies: ["lucide-react@1.0.0"],
      registryDependencies: [
        "button",
        "@shadcn/card",
        "https://example.com/r/segmented-control.json",
        "@tiller/chat-b",
      ],
      files: [
        {
          path: "web/src/components/chat/part.tsx",
          type: "registry:component",
        },
        {
          path: "web/src/components/chat/helper.ts",
          type: "registry:component",
        },
      ],
    },
    {
      name: "chat-b",
      files: [
        { path: "web/src/components/ai/base.tsx", type: "registry:component" },
      ],
    },
    {
      name: "chat-c",
      files: [
        { path: "web/src/components/ai/other.tsx", type: "registry:component" },
      ],
    },
  ],
}

const partAllowed = `import * as React from "react"
import type { A } from "@jrnxf/tiller/chat/client"
import { b } from "@/components/ui/button"
import { c } from "@/components/ui/segmented-control"
import { cc } from "@/components/ui/card"
import { d } from "lucide-react"
import { e } from "@/lib/utils"
import { f } from "@/components/ai/base"
import { g } from "./helper"
`

const partOut = [
  `import { h } from "@/components/ui/badge"`,
  `import { i } from "@/components/ai/other"`,
  `import { j } from "@/api/keys"`,
  `import { k } from "@tanstack/react-router"`,
  `import { l } from "@jrnxf/tiller/define"`,
  `import { m } from "node:path"`,
  `import { n } from "../../hooks/use-now"`,
]

const outside = [
  `import { a } from "../../runner/store/store"`,
  `import type { B } from "@shared/notify/web-push"`,
  `import { c } from "@/api/keys"`,
  `import { d } from "@jrnxf/tiller/define"`,
  `export { e } from "../../web/src/api/view"`,
  `const f = import("../../runner/main")`,
  `import { g } from "@/chat/client/turns"`,
  `type H = import("../../runner/store/store").Store`,
  `import i = require("../../runner/main")`,
  `const j = require("../../runner/main")`,
]

test("chat-wall reports each import across the wall of chat/ or out of a registry item, and no other", async () => {
  const dir = await tempPackage("chat-wall-")
  try {
    await mkdir(join(dir, "chat/client"), { recursive: true })
    await writeFile(join(dir, "chat/client/inside.ts"), inside)
    await writeFile(join(dir, "chat/client/outside.ts"), outside.join("\n"))
    // A web file: `@/` is web/src there. A runner file: `@/` is the root.
    await mkdir(join(dir, "web/src/api"), { recursive: true })
    await writeFile(join(dir, "web/src/api/door.ts"), fromOutside)
    await writeFile(join(dir, "registry.json"), JSON.stringify(registry))
    await mkdir(join(dir, "web/src/components/chat"), { recursive: true })
    await writeFile(
      join(dir, "web/src/components/chat/part.tsx"),
      partAllowed + partOut.join("\n"),
    )
    await writeFile(join(dir, "web/src/components/chat/helper.ts"), "")
    // A part that no item lists.
    await writeFile(join(dir, "web/src/components/chat/stray.ts"), "")
    await mkdir(join(dir, "runner/watch"), { recursive: true })
    await writeFile(join(dir, "runner/watch/into.ts"), intoChat.join("\n"))
    const found = await findings(dir, ["chat", "web", "runner"], "chat-wall")
    expect(found).toEqual(
      [
        ...outside.map((_, i) => `chat/client/outside.ts:${i + 1}`),
        ...intoChat.map((_, i) => `runner/watch/into.ts:${i + 1}`),
        ...partOut.map(
          (_, i) =>
            `web/src/components/chat/part.tsx:${partAllowed.split("\n").length + i}`,
        ),
        "web/src/components/chat/stray.ts:1",
      ].toSorted(),
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// The wall around desktop/: if the rule stops reporting, the web UI can
// import Electron or main-process code and break in a browser, or the shell
// can pull runner code into the app.
const desktopInside = `import { app } from "electron"
import { join } from "node:path"
import { a } from "./scheme"
import type { B } from "../contract"
import { c } from "@jrnxf/tiller/chat/protocol"
import { d } from "@jrnxf/tiller/runner/launchd"
`

const desktopOut = [
  `import { f } from "../../runner/main"`,
  `import { g } from "@/web/src/lib/theme"`,
  `import { h } from "@shared/notify/web-push"`,
  `import { i } from "@jrnxf/tiller/define"`,
  `const j = import("../../runner/main")`,
  // Only the door of the launch agent, not another runner path.
  `import { m } from "@jrnxf/tiller/runner/launchd/agent"`,
  // The workspace package name reaches desktop/ without a relative path.
  `import { k } from "@jrnxf/tiller-desktop/main/scheme"`,
  `import { l } from "@jrnxf/tiller-desktop/contract"`,
]

const intoDesktop = [
  `import { app } from "electron"`,
  `import { scheme } from "../../../desktop/main/scheme"`,
  `export * from "../../../desktop/preload"`,
  `type B = import("electron").BrowserWindow`,
  `import { n } from "@jrnxf/tiller-desktop/main/scheme"`,
  `import { o } from "@jrnxf/tiller-desktop"`,
]

test("desktop-wall reports each import across the wall of desktop/, and no other", async () => {
  const dir = await tempPackage("desktop-wall-")
  try {
    await mkdir(join(dir, "desktop/main"), { recursive: true })
    await writeFile(
      join(dir, "desktop/main/inside.ts"),
      desktopInside + desktopOut.join("\n"),
    )
    await writeFile(
      join(dir, "desktop/contract.ts"),
      `import type { A } from "./main/inside"`,
    )
    await mkdir(join(dir, "web/src/lib"), { recursive: true })
    await writeFile(
      join(dir, "web/src/lib/shell.ts"),
      [
        `import { SHELL_GLOBAL, type ShellApi } from "../../../desktop/contract"`,
        ...intoDesktop,
        // The contract by the package name is the one door, as by a path.
        `import type { ShellApi as P } from "@jrnxf/tiller-desktop/contract"`,
      ].join("\n"),
    )
    const found = await findings(dir, ["desktop", "web"], "desktop-wall")
    expect(found).toEqual(
      [
        ...desktopOut.map(
          (_, i) =>
            `desktop/main/inside.ts:${desktopInside.split("\n").length + i}`,
        ),
        "desktop/contract.ts:1",
        ...intoDesktop.map((_, i) => `web/src/lib/shell.ts:${i + 2}`),
      ].toSorted(),
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

const phoneInside = `import { useState } from "react"
import { fetch } from "expo/fetch"
import type { SourceInfo } from "@jrnxf/tiller/chat/protocol"
import { machineFetch } from "@shared/machine/machine-fetch"
import { all } from "../modules/tiller-vault"
`

const phoneOut = [
  `import { cn } from "../../web/src/lib/utils"`,
  `import { typedCode } from "../../shared/machine/pairing-link"`,
  `import { join } from "node:path"`,
  `import { d } from "@/lib/keys"`,
  `import { h } from "@jrnxf/tiller"`,
]

const intoPhone = [
  `import { theme } from "../../phone/src/theme"`,
  `import { q } from "@jrnxf/tiller-phone/src/theme"`,
]

test("phone-wall reports each import across the wall of phone/, and no other", async () => {
  const dir = await tempPackage("phone-wall-")
  try {
    await mkdir(join(dir, "phone/src"), { recursive: true })
    await writeFile(
      join(dir, "phone/src/inside.ts"),
      phoneInside + phoneOut.join("\n"),
    )
    await mkdir(join(dir, "web/src"), { recursive: true })
    await writeFile(join(dir, "web/src/lib.ts"), intoPhone.join("\n"))
    const found = await findings(dir, ["phone", "web"], "phone-wall")
    expect(found).toEqual(
      [
        ...phoneOut.map(
          (_, i) => `phone/src/inside.ts:${phoneInside.split("\n").length + i}`,
        ),
        ...intoPhone.map((_, i) => `web/src/lib.ts:${i + 1}`),
      ].toSorted(),
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
