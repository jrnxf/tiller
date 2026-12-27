/** The keys of the query caches. A shorter key is the prefix of a family. */
export const keys = {
  // The marks of the repositories that threads name (needs-you sidebar,
  // issue 06). A `marks` frame of the live stream reads it again.
  repositoryMarks: ["repository-marks"] as const,
  // One page of agent HTML through the bridge to the runner (desktop shell
  // spec 5.3). An attachment does not change, so it is read once.
  agentHtml: (path: string) => ["runner", "agent-html", path] as const,
  machine: ["machine"] as const,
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
}
