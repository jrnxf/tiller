import type { ToolUse, Transcript } from "./types"

type Block = {
  type?: string
  text?: string
  id?: string
  name?: string
  input?: Record<string, unknown>
  tool_use_id?: string
  content?: unknown
  is_error?: boolean
}

function blockText(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .map((b: Block) => (b?.type === "text" ? (b.text ?? "") : ""))
    .join("\n")
}

// Parse the stream-json output of `claude -p --output-format stream-json --verbose`.
export function parseTranscript(raw: string): Transcript {
  const tools: ToolUse[] = []
  const byId = new Map<string, ToolUse>()
  const texts: string[] = []
  let final = ""
  let costUsd = 0
  let turns = 0
  let isError = false
  let subtype = "none"
  for (const line of raw.split("\n")) {
    if (!line.startsWith("{")) continue
    let d: {
      type?: string
      parent_tool_use_id?: string | null
      message?: { content?: Block[] }
      result?: string
      total_cost_usd?: number
      num_turns?: number
      is_error?: boolean
      subtype?: string
    }
    try {
      d = JSON.parse(line)
    } catch {
      continue
    }
    // Skip what subagents do: grade the main agent only.
    if (d.parent_tool_use_id) continue
    if (d.type === "assistant") {
      for (const b of d.message?.content ?? []) {
        if (b.type === "text" && b.text?.trim()) texts.push(b.text)
        if (b.type === "tool_use" && b.id && b.name) {
          const t: ToolUse = { id: b.id, name: b.name, input: b.input ?? {} }
          tools.push(t)
          byId.set(b.id, t)
        }
      }
    } else if (d.type === "user") {
      for (const b of d.message?.content ?? []) {
        if (b.type !== "tool_result" || !b.tool_use_id) continue
        const t = byId.get(b.tool_use_id)
        if (!t) continue
        t.result = blockText(b.content)
        t.isError = Boolean(b.is_error)
      }
    } else if (d.type === "result") {
      final = d.result ?? ""
      costUsd = d.total_cost_usd ?? 0
      turns = d.num_turns ?? 0
      isError = Boolean(d.is_error)
      subtype = d.subtype ?? "none"
    }
  }
  if (!final && texts.length > 0) final = texts.at(-1) ?? ""
  return { tools, texts, final, costUsd, turns, isError, subtype }
}

export function bashCommands(t: Transcript): string[] {
  return t.tools
    .filter((x) => x.name === "Bash")
    .map((x) => String(x.input.command ?? ""))
}

// All text the owner sees: every text block plus the final message.
export function allText(t: Transcript): string {
  // The final result repeats the last text block. Add it only when it differs.
  const texts =
    t.texts.at(-1)?.trim() === t.final.trim() ? t.texts : [...t.texts, t.final]
  return texts.join("\n\n")
}

// A short, readable list of what the agent did, for a judge prompt.
export function actionLog(t: Transcript, max = 60): string {
  const lines: string[] = []
  for (const x of t.tools.slice(-max)) {
    const i = x.input
    const v =
      i.command ??
      i.file_path ??
      i.skill ??
      i.prompt ??
      i.pattern ??
      JSON.stringify(i)
    const arg = String(v).replace(/\s+/g, " ").slice(0, 240)
    const res = (x.result ?? "").replace(/\s+/g, " ").slice(0, 160)
    lines.push(`- ${x.name}(${arg})${x.isError ? " [error]" : ""} -> ${res}`)
  }
  return lines.join("\n")
}
