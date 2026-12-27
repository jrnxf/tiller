// A pattern typo would let an old name back in, or block a name that stays.
import { expect, test } from "bun:test"

import { oldNames } from "./old-names"

test("the check finds each old name and leaves the names that stay", () => {
  const old = [
    "co = com.github.jrnxf.agents.runner",
    "bin/agents-runner",
    "~/Library/Application Support/agents/runner",
    String.raw`rm -rf ~/Library/Application\ Support/agents`,
    "~/Library/Logs/agents/runner.log",
    "agents://threads/1",
    'export const DATA_FOLDER = "Agents"',
    "~/.local/share/agents/runner",
    "$XDG_STATE_HOME/agents/logs",
    'clientInfo: { name: "agents", version: "1" }',
    'import { defineAgent } from "@jrnxf/agents/define"',
    '"agents-source": "./platform/define/index.ts"',
    "https://github.com/jrnxf/agents",
    "AGENTS_RUNNER_DATA=/home/user/data",
    "the folder .agents/profile.jsonc",
    "// oxlint-disable-next-line agents/no-raw-sql -- a PRAGMA",
    "scripts/lint/agents-plugin.ts",
    'meta: { name: "agents" },',
    "mcp_servers.agents_thread",
    "skills/agents-runs/SKILL.md",
    '"agents": "./platform/cli.ts"',
    "Usage: agents <command>",
    "./node_modules/.bin/agents check",
    "Run it by hand: agents check",
    "the agents service",
    'export const defaultImage = "agents-sandbox:2"',
    "the volume agents-run-1",
    "LABEL agents.build=x",
    "MemoryMax of agents.slice",
    'const LAST_KEY = "agents.last-editor"',
    'localStorage.getItem("agents:sidebar-hidden")',
    'const CHANNEL = "agents_ticket_changes"',
    "__Host-agents_session",
    "/srv/agents/app",
    "sudo systemctl restart agents.service",
    "sudo systemctl enable --now agents",
    "sudo -u agents -H bun install",
    "createdb app --owner agents",
    "install -d -o agents -g agents data",
    "DATABASE_URL=postgres://app:x@127.0.0.1:5432/agents",
    "return `agents-${checkInstance(instance)}.slice`",
    "app/agents-$(date +%F).dump",
  ]
  const kept = [
    "~/Library/LaunchAgents/co.jrnxf.tiller.runner.plist",
    "https://agents.example.com",
    '<PageHeader title="Agents" />',
    "~/.claude/agents/reviewer.md",
    ".agents/skills/tiller-runs",
    "AGENTS.md",
    "the loader reads the agents start file",
    "const rest = agents.slice(shown)",
    'mkdtempSync(join(tmpdir(), "acp-agents-"))',
    "agents.max_threads",
  ]
  for (const line of old) expect(oldNames("a.ts", line)).toHaveLength(1)
  for (const line of kept) expect(oldNames("a.ts", line)).toEqual([])
})
