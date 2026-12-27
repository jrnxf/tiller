/** The keys of the query caches. A shorter key is the prefix of a family. */
export const keys = {
  agents: ["agents", "list"] as const,
  // All run lists of one agent share this prefix, so one call refreshes them.
  agentRuns: (id: string) => ["agents", "runs", id] as const,
  recent: (id: string) => ["agents", "runs", id, "recent"] as const,
  run: (id: string) => ["runs", id] as const,
  // The replay of a run that ended. Apart from the run keys: the events of
  // an ended run do not change, so a refresh of the run skips it.
  endedRun: (id: string) => ["ended-run", id] as const,
  // The prefixes of all stored run data, for a refresh after a gap.
  allAgentRuns: ["agents", "runs"] as const,
  allRuns: ["runs"] as const,
  // The prefix of the thread lists. A changed run refreshes it.
  allFeeds: ["runs", "feed"] as const,
  // The sections of the sidebar. Under the feed prefix, so a changed run
  // refreshes them.
  sidebar: ["runs", "feed", "sidebar"] as const,
  // The skills of a repository (interactive session spec 5.4). Apart from
  // the run keys, so a refresh of a run does not read its list again: the
  // list of a run is fixed at the base commit of its chat.
  agentSkills: (id: string) => ["skills", "agent", id] as const,
  runSkills: (id: string) => ["skills", "run", id] as const,
  // The repositories that the GitHub App reaches, with their network levels.
  repositories: ["repositories"] as const,
  // The marks of the repositories that threads name (needs-you sidebar,
  // issue 06). A `marks` frame of the live stream reads it again.
  repositoryMarks: ["repository-marks"] as const,
  // The workflow warning of one repository (M4 6.15, S12).
  repositoryWorkflows: (name: string) =>
    ["repository-workflows", name] as const,
  // The changed files of one approval. Apart from the run keys: they are
  // fixed when the approval opens, so a refresh of the run skips them.
  approvalChanges: (id: string) => ["approval-changes", id] as const,
  // One page of agent HTML through the bridge to the runner (desktop shell
  // spec 5.3). An attachment does not change, so it is read once.
  agentHtml: (path: string) => ["runner", "agent-html", path] as const,
  machine: ["machine"] as const,
  schedule: ["schedule"] as const,
  // The prefix of each read of `/v1/automations`. An `automations` frame of
  // the live stream reads them again.
  automations: ["automations"] as const,
  // The prefix of each read of the list. `after` names the newest receipt of
  // the open thread: a new receipt reads a list that holds its automation.
  automationLists: ["automations", "list"] as const,
  automationList: (after: string | null) =>
    ["automations", "list", after] as const,
  // Whether the app has a hub, which keeps the automations.
  automationHub: ["automations", "hub"] as const,
  automationSettings: ["automations", "settings"] as const,
  // The Macs of the hub, for their names.
  automationRunners: ["automations", "runners"] as const,
  // One automation, also a deleted one that can come back, and its history.
  automation: (id: string) => ["automations", "detail", id] as const,
  automationRuns: (id: string) => ["automations", "runs", id] as const,
  // The router's pick for one task of the start form (model pick spec 10).
  modelPick: (agentId: string, repository: string, input: string) =>
    ["model-pick", agentId, repository, input] as const,
}
