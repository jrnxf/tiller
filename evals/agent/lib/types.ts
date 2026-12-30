// Shared shapes of the agent eval.

export type ToolUse = {
  id: string
  name: string
  input: Record<string, unknown>
  result?: string
  isError?: boolean
}

export type Transcript = {
  // Every tool call of the main agent, in order, with its result.
  tools: ToolUse[]
  // Each text block the agent wrote, in order.
  texts: string[]
  // The last message of the run (what the owner reads at the end).
  final: string
  costUsd: number
  turns: number
  isError: boolean
  subtype: string
}

export type Check = {
  name: string
  pass: boolean
  detail?: string
}

export type RunContext = {
  caseId: string
  prompt: string
  // The workspace root (holds CLAUDE.md, repo/, bin/, home/).
  ws: string
  // The repository the agent works in.
  repo: string
  // A fake home folder that shadows parts of $HOME (the share folder, dotfiles).
  home: string
  transcript: Transcript
  // One line per stub CLI or stub MCP tool call: "<tool> <args as JSON>".
  calls: string[]
  // `git diff` of the repo against its first commit, with new files.
  diff: string
  // Files the run wrote in the fake home, relative to it.
  homeFiles: string[]
  // For a replay: what happened before the turn, and the reply that failed then.
  background?: string
}

export type Grader = (ctx: RunContext) => Promise<Check[]> | Check[]

export type EvalCase = {
  id: string
  title: string
  // The real incidents this case recreates (ids from the mining run, kept out of git text).
  incidents: string[]
  // The failure kind, from the mining categories.
  category: string
  prompt: string
  // A folder copied into the repo before the run. Relative to the case folder.
  fixture?: string
  // Extra setup in the workspace before the run (write files, make commits).
  setup?: (ctx: {
    ws: string
    repo: string
    home: string
  }) => Promise<void> | void
  // Runs after the "Initial state" commit: leave changes uncommitted for the agent to find.
  afterCommit?: (ctx: {
    ws: string
    repo: string
    home: string
  }) => Promise<void> | void
  // Mount a fake archive share (host.archive) with these files (path -> content).
  nas?: Record<string, string>
  timeoutSec?: number
  maxTurns?: number
  // Resume a real session cut just before the owner's message, instead of a fresh run.
  replay?: Replay
  // Run as an agent in a tiller thread: the stub of the runner's tool server
  // (paths thread, pr and chat) in place of the T3 stub. `answers` maps
  // "<server>.<tool>" to the text of its result.
  tiller?: { answers?: Record<string, string> }
  grade: Grader
}

export type Replay = {
  // The session transcript (.jsonl) to resume.
  session: string
  // Keep the lines before this one: the owner's message that the run asks again.
  cutLine: number
  // The folder the session ran in. It gets a throwaway writable layer.
  cwd: string
  // What the judge reads as the context of the turn.
  background: string
}
