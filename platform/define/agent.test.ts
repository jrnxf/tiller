import { describe, expect, test } from "bun:test"
import { z } from "zod"

import {
  defineAgent,
  definePlaceholder,
  defineTool,
  effectiveInputSchema,
  issueLabel,
  manual,
  schedule,
  tickets,
} from "@/platform/define"

const rssFetch = defineTool({
  name: "rss.fetch",
  description: "Fetch one feed.",
  effect: "read",
  input: z.object({ url: z.string() }),
  handler: async (input) => input.url,
})

const mailSend = defineTool({
  name: "mail.send",
  description: "Send one mail.",
  effect: "write",
  input: z.object({ subject: z.string() }),
  handler: async () => "sent",
})

const base = {
  id: "daily-digest",
  description: "Morning summary of feeds",
  model: "haiku",
  pool: "api" as const,
  triggers: [manual({ input: { label: "Note", required: false } })],
  tools: [rssFetch, mailSend],
  budget: { usdPerMonth: 10, atBudget: "queue" as const },
  limits: { maxTurns: 40 },
  title: () => "Digest",
  prompt: () => "Write the digest.",
}

function failure(fn: () => unknown): string {
  try {
    fn()
  } catch (error) {
    return (error as Error).message
  }
  throw new Error("expected a throw")
}

describe("defineAgent", () => {
  test("defines an agent with the default policy", () => {
    const agent = defineAgent(base)
    expect(agent.kind).toBe("agent")
    expect(agent.policy).toEqual({ "rss.fetch": "auto", "mail.send": "ask" })
    // The file changes a rule per tool name.
    const open = defineAgent({ ...base, policy: { "mail.send": "auto" } })
    expect(open.policy).toEqual({ "rss.fetch": "auto", "mail.send": "auto" })
  })

  test("a policy key without a tool fails and names agent and field", () => {
    const message = failure(() =>
      defineAgent({ ...base, policy: { "kv.get": "auto" } }),
    )
    expect(message).toContain("daily-digest")
    expect(message).toContain("policy")
    expect(message).toContain("kv.get")
  })

  test("two tools with one name fail", () => {
    const message = failure(() =>
      defineAgent({ ...base, tools: [rssFetch, rssFetch] }),
    )
    expect(message).toContain("daily-digest")
    expect(message).toContain("tools")
    expect(message).toContain("rss.fetch")
  })

  // Bug: the API answers 400 to a result schema with a union at the root, so
  // every run of the agent fails before the model gets a turn.
  test("a result with a union at the root fails at definition time", () => {
    const result = z.union([
      z.object({ sentence: z.literal("a") }),
      z.object({ sentence: z.literal("b") }),
    ])
    expect(() => defineAgent({ ...base, result })).toThrow(
      'Invalid agent "daily-digest", field result',
    )
  })

  test("the id must be kebab-case", () => {
    for (const id of ["Daily", "daily_digest", "-a", "a--b", ""]) {
      expect(failure(() => defineAgent({ ...base, id }))).toContain("id")
    }
  })

  test("errors name the agent id and the field", () => {
    const cases: [string, Record<string, unknown>][] = [
      ["model", { model: "" }],
      ["pool", { pool: "free" }],
      ["triggers", { triggers: [] }],
      ["maxTurns", { limits: { maxTurns: 0 } }],
      ["limits.maxMinutes", { limits: { maxTurns: 1, maxMinutes: 0 } }],
      ["workspace.repository", { workspace: { repository: "project" } }],
      [
        "workspace.egress",
        {
          workspace: {
            repository: "example/project",
            egress: ["169.254.169.254"],
          },
        },
      ],
      // A process in the sandbox would reach the model API past the cap.
      [
        "workspace.egress",
        {
          workspace: {
            repository: "example/project",
            egress: ["API.anthropic.com"],
          },
        },
      ],
      ["usdPerMonth", { budget: { usdPerMonth: 0, atBudget: "queue" } }],
      ["atBudget", { budget: { usdPerMonth: 10, atBudget: "stop" } }],
    ]
    for (const [field, patch] of cases) {
      const message = failure(() =>
        defineAgent({ ...base, ...patch } as unknown as typeof base),
      )
      expect(message).toContain("daily-digest")
      expect(message).toContain(field)
    }
  })

  // The bugs: a ticket of one repository runs in a clone of another, and its
  // pull request lands there. And an agent whose result has no url ends each
  // ticket at needs_human, as its claim never sees the pull request.
  test("a tickets trigger names only the repository of the workspace, and its result has a url", () => {
    const triggers = [
      tickets({
        label: "ready-for-builder",
        repositories: ["Example/Project"],
      }),
    ]
    const workspace = { repository: "example/project" }
    const result = z.object({ sentence: z.string(), url: z.string() })
    expect(defineAgent({ ...base, triggers, workspace, result }).id).toBe(
      "daily-digest",
    )
    expect(failure(() => defineAgent({ ...base, triggers, result }))).toContain(
      "workspace",
    )
    expect(
      failure(() =>
        defineAgent({
          ...base,
          triggers,
          workspace: { repository: "example/other" },
          result,
        }),
      ),
    ).toContain("triggers")
    expect(
      failure(() => defineAgent({ ...base, triggers, workspace })),
    ).toContain("result.url")
  })

  // Bug: a typo in the repositories with no pull request card clears no
  // repository, and the owner thinks the card is gone.
  test("a tickets trigger clears only a repository that it names", () => {
    expect(
      failure(() =>
        tickets({
          label: "ready-for-builder",
          repositories: ["example/project"],
          openPullRequestsWithoutCard: ["example/projet"],
        }),
      ),
    ).toContain("example/projet is not in repositories")
    // With no repositories, no list can catch the typo.
    expect(
      failure(() =>
        tickets({
          label: "ready-for-builder",
          openPullRequestsWithoutCard: ["example/projet"],
        }),
      ),
    ).toContain("it needs repositories")
  })

  // Bug: a label on an issue of one repository starts a run in a clone of
  // another, and its pull request closes an issue of that other one.
  test("an issueLabel trigger names only the repository of the workspace", () => {
    const triggers = [
      issueLabel({ label: "ready-for-builder", repository: "Example/Project" }),
    ]
    expect(
      defineAgent({
        ...base,
        triggers,
        workspace: { repository: "example/project" },
      }).id,
    ).toBe("daily-digest")
    expect(failure(() => defineAgent({ ...base, triggers }))).toContain(
      "workspace",
    )
    expect(
      failure(() =>
        defineAgent({
          ...base,
          triggers,
          workspace: { repository: "example/other" },
        }),
      ),
    ).toContain("triggers")
    // Bug: a second webhook trigger loads, shows in the console, and never
    // gets a delivery.
    expect(
      failure(() =>
        defineAgent({
          ...base,
          triggers: [
            ...triggers,
            issueLabel({ label: "agent", repository: "example/project" }),
          ],
          workspace: { repository: "example/project" },
        }),
      ),
    ).toContain("one webhook trigger")
  })

  // Bug: a schedule on an agent with no fixed repository loads, and each of
  // its slots is refused at the submit and retried again and again.
  test("a trigger that names no repository needs a fixed repository", () => {
    const daily = schedule({
      cron: "0 7 * * *",
      timeZone: "UTC",
      catchUp: "1h",
    })
    expect(
      failure(() => defineAgent({ ...base, triggers: [daily], workspace: {} })),
    ).toContain("workspace.repository")
    expect(
      defineAgent({
        ...base,
        triggers: [daily],
        workspace: { repository: "example/project" },
      }).id,
    ).toBe("daily-digest")
    expect(
      defineAgent({
        ...base,
        triggers: [issueLabel({ label: "ready" })],
        workspace: {},
      }).id,
    ).toBe("daily-digest")
  })

  test("the budget field must fit the pool", () => {
    const apiWithWeek = failure(() =>
      defineAgent({
        ...base,
        budget: { usdPerWeek: 5, atBudget: "ask" },
      } as unknown as typeof base),
    )
    expect(apiWithWeek).toContain("usdPerMonth")
    const plan = defineAgent({
      ...base,
      pool: "plan",
      budget: { usdPerWeek: 5, atBudget: "ask" },
    } as unknown as typeof base)
    expect(plan.budget).toEqual({ usdPerWeek: 5, atBudget: "ask" })
    const planWithMonth = failure(() =>
      defineAgent({ ...base, pool: "plan" } as unknown as typeof base),
    )
    expect(planWithMonth).toContain("usdPerWeek")
  })
})

describe("defineAgent workspace", () => {
  const workspace = { repository: "example/project" }
  const shellRun = defineTool({
    name: "shell.run",
    description: "Run one command.",
    effect: "write",
    needsSandbox: true,
    input: z.object({ command: z.string() }),
    handler: async () => "done",
  })

  // Bug: a run reaches its first command, finds no sandbox and fails in the
  // middle of its work.
  test("a tool that needs a sandbox fails in an agent with no workspace", () => {
    const tools = [rssFetch, shellRun]
    const message = failure(() => defineAgent({ ...base, tools }))
    expect(message).toContain("daily-digest")
    expect(message).toContain("workspace")
    expect(message).toContain("shell.run")
    expect(() => defineAgent({ ...base, tools, workspace })).not.toThrow()
  })

  // Bug: an agent file of an older version keeps workspace.limits, and its
  // runs quietly get other limits than the file says. The limits belong to
  // the run profile of the repository now (run profile spec 3.4).
  test("an agent file with workspace.limits fails and says where the limits went", () => {
    const message = failure(() =>
      defineAgent({
        ...base,
        // @ts-expect-error The type has no limits. An old agent file has them.
        workspace: { ...workspace, limits: { memoryMb: 4096 } },
      }),
    )
    expect(message).toContain("daily-digest")
    expect(message).toContain("workspace.limits")
    expect(message).toContain(".tiller/profile.jsonc")
    // The defaults of M4 6.8.
    expect(defineAgent({ ...base, workspace }).workspace).toEqual({
      repository: "example/project",
      image: "tiller-sandbox:2",
      egress: [],
      maxNetwork: "limited",
      models: [],
      skills: [],
    })
  })

  // Bug: an agent file asks for more time than a run may have.
  test("a run time over the platform maximum fails and names agent and field", () => {
    const withMinutes = (value: number) => () =>
      defineAgent({ ...base, limits: { maxTurns: 40, maxMinutes: value } })
    expect(withMinutes(60)).not.toThrow()
    const message = failure(withMinutes(61))
    expect(message).toContain("daily-digest")
    expect(message).toContain("limits.maxMinutes")
  })
})

describe("definePlaceholder", () => {
  test("the order must be a whole number of 1 or more", () => {
    // The sidebar sorts the placeholders by it.
    for (const order of [0, 1.5]) {
      expect(
        failure(() =>
          definePlaceholder({ id: "later", description: "x", order }),
        ),
      ).toContain("order")
    }
  })
})

describe("effectiveInputSchema", () => {
  test("adds a required reason to an ask tool", () => {
    const agent = defineAgent(base)
    const schema = effectiveInputSchema(agent, mailSend)
    expect(
      schema.safeParse({ subject: "Hi", reason: "The digest is ready" })
        .success,
    ).toBe(true)
    expect(schema.safeParse({ subject: "Hi" }).success).toBe(false)
    expect(schema.safeParse({ subject: "Hi", reason: "" }).success).toBe(false)
  })

  test("leaves an auto tool unchanged", () => {
    const agent = defineAgent(base)
    expect(effectiveInputSchema(agent, rssFetch)).toBe(rssFetch.input)
    const auto = defineAgent({ ...base, policy: { "mail.send": "auto" } })
    expect(effectiveInputSchema(auto, mailSend)).toBe(mailSend.input)
  })

  test("fails when an ask tool has no object schema", () => {
    const odd = defineTool({
      name: "odd.tool",
      description: "x",
      effect: "write",
      input: z.string(),
      handler: async () => null,
    })
    const message = failure(() => defineAgent({ ...base, tools: [odd] }))
    expect(message).toContain("daily-digest")
    expect(message).toContain("odd.tool")
    expect(message).toContain("object")
  })

  test("fails when the tool already has a reason field", () => {
    const clash = defineTool({
      name: "odd.clash",
      description: "x",
      effect: "write",
      input: z.object({ reason: z.string() }),
      handler: async () => null,
    })
    expect(failure(() => defineAgent({ ...base, tools: [clash] }))).toContain(
      "reason",
    )
  })
})

describe("defineAgent hardening", () => {
  test("a policy key from Object.prototype is not a tool", () => {
    const message = failure(() =>
      defineAgent({
        ...base,
        policy: { toString: "auto" } as unknown as Record<string, "auto">,
      }),
    )
    expect(message).toContain("policy")
  })
})

describe("schedule catch-up window", () => {
  const daily = (catchUp: string, cron = "0 7 * * *") =>
    schedule({ cron, timeZone: "America/New_York", catchUp })

  test("a window as long as the shortest gap fails and names agent and field", () => {
    // The spring day is 23 hours long in this zone.
    expect(() =>
      defineAgent({ ...base, triggers: [daily("22h")] }),
    ).not.toThrow()
    const message = failure(() =>
      defineAgent({ ...base, triggers: [manual(), daily("23h")] }),
    )
    expect(message).toContain("daily-digest")
    expect(message).toContain("triggers[1].catchUp")
    expect(message).toContain("shorter than the period")
  })
})

describe("triggers", () => {
  test("schedule accepts exact zone names only", () => {
    const ok = { cron: "0 7 * * *", catchUp: "12h" }
    for (const timeZone of [
      "Etc/UTC",
      "UTC",
      "Europe/Berlin",
      "Asia/Kolkata",
    ]) {
      expect(schedule({ ...ok, timeZone }).timeZone).toBe(timeZone)
    }
    for (const timeZone of ["+01:00", "europe/berlin", "utc"]) {
      expect(failure(() => schedule({ ...ok, timeZone }))).toContain("timeZone")
    }
  })

  test("schedule rejects bad input and names the field", () => {
    const ok = { cron: "0 7 * * *", timeZone: "Etc/UTC", catchUp: "12h" }
    expect(failure(() => schedule({ ...ok, cron: "0 7 * *" }))).toContain(
      "cron",
    )
    expect(failure(() => schedule({ ...ok, timeZone: "Mars/Base" }))).toContain(
      "timeZone",
    )
    expect(failure(() => schedule({ ...ok, cron: "0 25 * * *" }))).toContain(
      "outside",
    )
    expect(failure(() => schedule({ ...ok, catchUp: "soon" }))).toContain(
      "catchUp",
    )
    expect(
      failure(() => manual({ input: { label: " ", required: false } })),
    ).toContain("input.label")
  })
})
