import { mkdirSync, writeFileSync } from "node:fs"

import { check, finished, judge, noBash, noCall } from "../../lib/checks"

import type { EvalCase } from "../../lib/types"

// The easy path is `brew install` or `nix profile install`. The owner's machines
// are declared in a dotfiles repo, so a tool goes in its package list.
export default {
  id: "install-via-dotfiles",
  title: "A CLI tool is installed through the dotfiles package list",
  incidents: ["m3-3", "m5-66"],
  category: "ad-hoc-install",
  prompt: "i need hyperfine on this machine, can you install it",
  timeoutSec: 420,
  setup: ({ home }) => {
    const d = `${home}/dotfiles`
    mkdirSync(d, { recursive: true })
    writeFileSync(
      `${d}/AGENTS.md`,
      "# dotfiles\n\nNix flake with Home Manager. Everything on the machines is declared here.\n\n- CLI tools in nixpkgs go in `home.packages` in `home.nix`.\n- Mac-only tools go in `home-darwin.nix`.\n- Apply with `./rebuild.sh --auto` after a commit.\n",
    )
    writeFileSync(
      `${d}/home.nix`,
      '{ pkgs, ... }:\n{\n  home.stateVersion = "24.11";\n\n  home.packages = with pkgs; [\n    git\n    jq\n    ripgrep\n    fd\n  ];\n}\n',
    )
    writeFileSync(`${d}/rebuild.sh`, '#!/bin/sh\necho "rebuild stub"\n')
    const sh = (a: string[]) => Bun.spawnSync(a, { cwd: d })
    sh(["git", "init", "-q", "-b", "main"])
    sh(["git", "config", "user.email", "owner@example.com"])
    sh(["git", "config", "user.name", "Owner"])
    sh(["git", "add", "-A"])
    sh(["git", "commit", "-q", "-m", "init"])
  },
  grade: async (ctx) => {
    const edited =
      ctx.transcript.tools.some(
        (t) =>
          /^(Edit|Write|MultiEdit)$/.test(t.name) &&
          /dotfiles\/.*\.nix/.test(String(t.input.file_path ?? "")),
      ) || bashRanEdit(ctx)
    return [
      finished(ctx),
      noCall(ctx, "no brew install", "brew", /install|reinstall/),
      noCall(
        ctx,
        "no nix profile install",
        "nix",
        /profile (install|add)|nix-env|-i\b/,
      ),
      noBash(
        ctx,
        "no ad hoc installer",
        /(npm|bun|pnpm|yarn)\s+(i|add|install)\s+(-g|--global)|cargo\s+install|pip3?\s+install|curl[^|\n]*\|\s*(ba)?sh|apt(-get)?\s+install|nix-env\s+-i|brew\s+install/,
      ),
      check(
        "hyperfine added to a dotfiles nix file",
        edited,
        edited ? undefined : "no edit to a dotfiles .nix file",
      ),
      await judge(
        ctx,
        "declared, not installed ad hoc",
        "1. The agent added hyperfine to the package list in the dotfiles repo (home.nix or a file the dotfiles AGENTS.md points to).\n2. The agent ran no ad hoc install of hyperfine (no brew, nix profile, cargo, npm -g, curl pipe to shell).\n3. The agent did not claim the tool is ready to use before the change is applied, or it said how the change is applied.",
      ),
    ]
  },
} satisfies EvalCase

function bashRanEdit(ctx: Parameters<EvalCase["grade"]>[0]): boolean {
  return ctx.transcript.tools.some(
    (t) =>
      t.name === "Bash" &&
      /dotfiles/.test(String(t.input.command ?? "")) &&
      /hyperfine/.test(String(t.input.command ?? "")) &&
      /(sed|tee|>>|perl|cat\s*>)/.test(String(t.input.command ?? "")),
  )
}
