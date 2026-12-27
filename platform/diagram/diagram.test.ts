import { describe, expect, test } from "bun:test"
import { z } from "zod"

import { layoutDiagram, type PlacedNode } from "./layout"
import { diagramModel } from "./model"
import { traceSteps, type TraceRun } from "./trace"
import {
  defineAgent,
  defineTool,
  issueLabel,
  manual,
  tickets,
} from "@/platform/define"

import type { DiagramModel, DiagramNode, DiagramNodeId } from "./types"

const box = (
  id: DiagramNodeId,
  rows: number,
  extra: Partial<DiagramNode> = {},
): DiagramNode => ({
  id,
  tag: id.toUpperCase(),
  rows: Array.from({ length: rows }, (_, i) => ({
    key: "key",
    text: `${id} row ${i} with some width`,
    note: i % 2 === 0 ? "a note" : undefined,
  })),
  kind: "plain",
  ...extra,
})

// Every mix of the optional boxes, with short and tall boxes.
function shapes(): DiagramModel[] {
  const optional = ["reads", "sandbox", "results", "handoff", "writes"] as const
  const out: DiagramModel[] = []
  for (let mask = 0; mask < 2 ** optional.length; mask++) {
    for (const rows of [1, 9]) {
      const nodes: Extract<DiagramModel, { kind: "agent" }>["nodes"] = {
        inputs: box("inputs", rows),
        agent: box("agent", 3, { name: "agent", kind: "accent" }),
      }
      for (const [bit, id] of optional.entries()) {
        if (mask & (1 << bit)) nodes[id] = box(id, rows)
      }
      out.push({ kind: "agent", id: `shape-${mask}-${rows}`, nodes })
    }
  }
  return out
}

// Two boxes closer than this read as one, or leave no room for an arrow.
const gap = 24
const tooClose = (a: PlacedNode, b: PlacedNode) =>
  a.x < b.x + b.w + gap &&
  b.x < a.x + a.w + gap &&
  a.y < b.y + b.h + gap &&
  b.y < a.y + a.h + gap

// The last point of an SVG path of M, H, V and Q commands.
function end(d: string): { x: number; y: number } {
  let x = 0
  let y = 0
  for (const [, op = "", args = ""] of d.matchAll(/([MHVQ])\s*([^MHVQ]*)/g)) {
    const n = args
      .trim()
      .split(/[\s,]+/)
      .map(Number)
    if (op === "H") x = n[0] ?? x
    else if (op === "V") y = n[0] ?? y
    else {
      x = n.at(-2) ?? x
      y = n.at(-1) ?? y
    }
  }
  return { x, y }
}

describe("layoutDiagram", () => {
  // A user would see a box drawn over another box, a box cut off at the
  // edge of the figure, or an arrow that points at empty space, for an agent
  // with no reads, no results or no sandbox.
  test("boxes keep apart, and each arrow ends on its box", () => {
    for (const model of shapes()) {
      const layout = layoutDiagram(model)
      const { nodes } = layout
      const label = model.id
      for (const [i, a] of nodes.entries()) {
        expect(a.x >= 0 && a.y >= 0, label).toBe(true)
        expect(a.x + a.w <= layout.width, label).toBe(true)
        expect(a.y + a.h <= layout.height, label).toBe(true)
        for (const b of nodes.slice(i + 1)) {
          expect(tooClose(a, b), `${label}: ${a.id} and ${b.id}`).toBe(false)
        }
      }
      for (const edge of layout.edges) {
        const to = nodes.find((n) => n.id === edge.to)
        if (!to) throw new Error(`${label}: no box ${edge.to}`)
        const tip = end(edge.d)
        const onLeft = tip.x === to.x && tip.y > to.y && tip.y < to.y + to.h
        const onTop = tip.y === to.y && tip.x > to.x && tip.x < to.x + to.w
        expect(onLeft || onTop, `${label}: ${edge.from} to ${edge.to}`).toBe(
          true,
        )
      }
    }
  })
})

const prOpen = defineTool({
  name: "pr.open",
  description: "Opens a pull request.",
  effect: "write",
  input: z.object({ title: z.string() }),
  handler: async () => "opened",
})
const repoChecks = defineTool({
  name: "repo.checks",
  description: "Reads the checks.",
  effect: "read",
  input: z.object({}),
  handler: async () => "green",
})
const chatShow = defineTool({
  name: "chat.show",
  description: "Shows a chat.",
  effect: "read",
  input: z.object({}),
  handler: async () => "chat",
})

const coder = defineAgent({
  id: "coder",
  description: "Works on code in a sandbox",
  model: "opus",
  pool: "plan",
  triggers: [
    manual({ input: { label: "Task", required: true } }),
    issueLabel({ label: "ready" }),
    tickets({ label: "ready" }),
    tickets({ label: "ready", repositories: ["acme/kb"] }),
  ],
  workspace: {
    image: "tiller-sandbox:2",
    models: ["sonnet"],
    skills: ["tdd"],
  },
  tools: [prOpen, chatShow, repoChecks],
  budget: { usdPerWeek: 50, atBudget: "ask" },
  limits: { maxTurns: 20 },
  result: z.object({
    sentence: z.string(),
    label: z.enum(["pull request opened", "no change"]),
    url: z.string().optional(),
  }),
  title: () => "Task",
  prompt: () => "Work.",
})

const ticketRun: TraceRun = {
  trigger: "ticket",
  repository: "acme/kb",
  tools: [
    { name: "repo.checks", done: true },
    { name: "Bash", done: true },
    { name: "repo.checks", done: true },
    { name: "pr.open", done: true },
  ],
  sandbox: true,
  network: "full",
  // The run model is a resolved id, as the workspace models are.
  model: coder.workspace?.models[0] ?? null,
  state: "succeeded",
  label: "pull request opened",
  handoff: false,
}

describe("traceSteps", () => {
  // The trace must show the path the run took: a ticket run on acme/kb
  // that lit the "every repo" tickets row, a sandbox tool lit as a read, or
  // a pr.open with no approval pause would tell the owner a false story.
  test("lights the trigger, tools, sandbox and result of the run", () => {
    const model = diagramModel(coder)
    if (model.kind !== "agent") throw new Error("not an agent")
    const steps = traceSteps(model, ticketRun)
    const rowText = (row: { node: DiagramNodeId; row: number }) =>
      model.nodes[row.node]?.rows[row.row]?.text
    const lit = steps.flatMap((step) =>
      step.kind === "rows"
        ? step.rows.map((row) => `${row.node}:${rowText(row)}`)
        : (step.kind === "start" || step.kind === "end") && step.row
          ? [`${step.row.node}:${rowText(step.row)}`]
          : [],
    )
    expect(lit).toEqual([
      "inputs:ready",
      "reads:repo.checks",
      "sandbox:tiller-sandbox:2",
      "sandbox:limited",
      "sandbox:claude-sonnet-5-5",
      "writes:pr.open",
      "results:pull request opened",
    ])
    const start = steps[0]
    expect(start?.kind === "start" && start.row?.row).toBe(3)
    expect(steps.find((step) => step.kind === "approval")).toEqual({
      kind: "approval",
      say: "pr.open waits for the owner",
      answer: "The owner approved",
    })
  })
})
