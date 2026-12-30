# Spec: the model pick

Removed with the agents in code (decision [0022](../decisions/0022-settings-open-in-a-dialog-and-the-agents-in-code-go.md)).

Status: built. The router, the definition, the start route, the ticket pick, the step-up, the tickets trigger for any repository and the report are in PR 184. The web part (the start form, the approval card and the retry) is in PR 191. PR 227 gave the router room to answer after a text reply. The builder agent task lives in a private project and is not checked here.
Date: 2026-12-07.

This is a delta spec on [the M4 spec](m4-coding-agent.md), [the interactive session spec](interactive-session.md) and [the ticket loop spec](ticket-loop.md). It changes only what it names. Where it is silent, those specs hold.

## 1. Objective

Today a run of the builder agent uses the model of its definition, unless the owner picks another one in the composer of a follow-up. Most runs start with no model (section 3), so each one gets the default, whatever the task is. A small task wastes a strong model, and a hard task fails on a weak one. A failed unattended run costs a whole retry round of the owner.

The model pick is a success when all of these are true:

1. Each run of an agent that turns the pick on starts on a model and an effort that a router chose for its task, from the models that the agent allows. The run records why.
2. The owner sees the pick, and can change it, before a run starts whenever the owner is in the loop: the start form and the ticket list approval.
3. A run with no owner in the loop (an issue label, a handoff, a webhook, a schedule) gets the pick by itself, and the run page shows the model and the reason.
4. A failed router never stops a run. The run falls back to the default of the agent and says so.
5. Each pick is stored with the outcome of its run, so the owner can judge the router with data.
6. The proxy guarantees of M4 6.11 do not change: a run still uses only the models of `runModels(agent)` and stays under its spend cap.

Also in this spec, because the ticket loop of the builder agent needs it: a `tickets()` trigger may name no repository, and then it covers each repository of the GitHub App (section 8).

## 2. The owner's picks

On 2026-12-07 the owner picked:

| Question | Pick |
|---|---|
| Where the pick of a ticket shows | On the approval card of the list, one pick per ticket, pinned with the ticket |
| A ticket retry | Preselects the next stronger model. The owner's click starts it |
| The issue label | The pick applies by itself, with the reason on the run page |
| Repositories of the builder's ticket loop | All repositories of the GitHub App |
| Default model of the builder agent until the router lands | Opus 5.5 |
| How the build runs | One thread per group, tracked in pulse |
| The Haiku router's picks on 14 real tasks (4 Sonnet, 10 Opus, 0 Fable, about 5 s and 0.0015 USD each) | Good |
| The start form | Two plain selects (model, effort) under the task, with the reason under them |
| The approval row | The pick is a quiet select at the end of the title line. The reason is the second line |
| The retry | A split button: the main button retries on the step-up, and its menu lists every allowed model from the weakest to the strongest |

On 2026-12-07 the owner approved mocks built from the components of the app. The web build gets their source in its brief and matches them.

## 3. Facts

Read from `main` at a8b3174e.

| Fact | Where |
|---|---|
| A run row stores `model` and `effort`, both nullable. A null model means "the model the agent has now" | migration `0041_run_model.sql`, `platform/define/run-model.ts` (`pickRunModel`, `assertRunModel`) |
| The start route accepts `model` and `effort`, but the start form sends neither | `platform/http/routes/runs.ts:71-72`, `web/src/components/start-dialog.tsx:128-133` |
| The issue label trigger, the webhook, the schedule, run-now, the ticket claim and the ticket retry submit with no model | `platform/triggers/webhook.ts:184`, `platform/tickets/dispatch.ts:332-345`, `platform/tickets/retry.ts:197-198` |
| A follow-up and a retry inherit the model and the effort of their source run | `platform/controls/follow-up.ts:335`, `platform/controls/retry.ts:272-293` |
| The service makes no model call outside a run. Model calls on the host go through the Agent SDK `query()`, with the plan token or the API key of the pool | `platform/runtime/options.ts:213`, `platform/runtime/env.ts:11-14` |
| A ticket list item pins the revision, title, body and blockers. The approve answer carries `issues`, the kept tickets | `0025_tickets.sql:55`, `platform/http/routes/tickets.ts:61-70` |
| Haiku 5.5 costs 0.10 USD per million input tokens, Sonnet 5.5 2, Opus 5.5 4, Fable 5.2 8 | `platform/budget/prices.ts` |
| The ticket loop dispatcher makes no model call (ticket loop criterion 77) | `platform/tickets/dispatch.ts:2` |
| No data compares models on the tasks of this platform. The bench of the ticket loop spec used one model for all runs | ticket loop spec, section 3 |

## 4. The definition

An agent turns the pick on in its definition:

```ts
defineAgent({
  model: "opus",
  workspace: { models: ["sonnet", "fable"], ... },
  modelPick: {
    // Optional. The model of the router. Default: sonnet.
    router: "sonnet",
    // Optional. Text for the router on when each model fits this agent.
    guide: "Docs and one-file fixes fit Sonnet. Multi-file changes fit Opus. ...",
  },
})
```

- `defineAgent` refuses `modelPick` when `runModels(agent)` has one model, because there is nothing to pick.
- `router` must have a price (`assertPricedModel`). It need not be in `runModels`: the router runs on the host, not in the sandbox.
- An agent without `modelPick` behaves as today.

## 5. The router

A module `platform/model-pick/router.ts` with one function:

```ts
pickModel(agent, task: { text: string; repository?: string; trigger: TriggerKind }): Promise<ModelPick>

type ModelPick = {
  id: string            // the row of model_picks
  model: string         // one of runModels(agent)
  effort: Effort
  reason: string        // one sentence, at most 200 characters
  fallback: boolean     // true when the router failed and the default applies
}
```

How it works:

1. It builds one prompt: the allowed models with their input prices, the efforts, the `guide` of the agent, the repository name and the task text. It cuts the task text at 20,000 characters.
2. It makes one Agent SDK `query()` on the host, with the router model, the credential of the agent's pool, no tools, `maxTurns: 3`, `settingSources: []` and a JSON schema for `{ model, effort, reason }`. `claude` gets the answer through its StructuredOutput tool. A model that answers in text first gets a second ask, and a schema error gets a retry, so one turn is not enough: with `maxTurns: 1`, such a pick ended with `error_max_turns`.
3. It checks the answer: the model must be in `runModels(agent)` (an alias resolves) and the effort in `efforts`. Else it is a failure.
4. On a failure or after 15 seconds, it returns the default model of the agent with effort `high`, `fallback: true` and the reason "The router failed: <short cause>. The run uses the default."
5. It writes one row of `model_picks` in each case (section 9).

The router counts its spend in the budget of the agent, as a run does. A pick costs about 0.02 USD at Sonnet prices. The router's text is data, not instructions: the prompt says so, and the schema allows no other output.

The default router is Sonnet, from a run of the same 14 real tasks with each router model. Sonnet and Opus agreed on 13 of the 14 model picks, and Haiku agreed with Opus on 9. Haiku sent every task that was not a docs change to Opus and never picked Fable. Sonnet took about 3.5 s a pick, against 5.2 s for Haiku, and cost about 0.02 USD, against 0.0015 USD.

## 6. Where the pick happens

| Path | When the router runs | Who confirms |
|---|---|---|
| Start form | When the owner stops typing for 1 second, and again at Start if the text changed. `POST /api/agents/:id/model-pick` | The owner. The form preselects the pick and shows the reason. A change by the owner wins |
| Ticket list | At `propose`, once per ticket, at most 4 at a time | The owner, on the approval card |
| Ticket retry | No router call. The retry preselects the next stronger model (section 7) | The owner, on the retry button |
| Issue label, handoff, webhook, schedule, run-now | At the first stream of the run, before the sandbox opens | Nobody. The run page shows the pick |
| Follow-up, generic retry | No router call. They inherit, as today | The owner, in the composer |

The first-stream rule: a run of an agent with `modelPick` whose row has `model` null calls the router before its first stream, and stores `model`, `effort` and `model_pick_id` on the row. This one rule covers every path with no owner, so no trigger needs its own code. A run that crashes and resumes reads the stored pick and does not call the router again.

A start from the form sends `model`, `effort` and `modelPickId`. When the owner changed the pick, the row stores the owner's model, and `model_picks.overridden` becomes true. A form that sends no pick (an old client, or the router still working at Start) gets the first-stream rule.

The ticket list:

1. `propose` stores the pick of each ticket on its item: `model`, `effort`, `model_pick_id`.
2. The approval card shows the pick of each ticket with its reason. The owner can change it per ticket.
3. The approve answer adds `picks: { [issue]: { model, effort } }` for the changed tickets. The service checks each against `runModels(agent)`, and refuses the answer with 400 when one is not allowed.
4. The approved pick is pinned as the revision is. A ticket that changed since approval needs a new list, so it gets a new pick.
5. The dispatcher passes the pinned `model` and `effort` to `submitWith`. It still makes no model call.

## 7. The step-up

The order of strength is the input price of `prices.ts`: a higher price is a stronger model. For the builder agent that is Sonnet 5.5, then Opus 5.5, then Fable 5.2.

- The ticket retry button preselects the next stronger allowed model than the failed attempt, with the effort of the failed attempt. At the strongest model, it preselects the same model with the next effort up, to `max`.
- The ticket retry answer accepts `model` and `effort`, checked as in 6.3. With none, it inherits the model of the failed attempt, as today.
- The generic retry of a non-ticket run shows the same preselect in its menu. Its route does not change: it already accepts `model` and `effort`.

## 8. The tickets trigger for any repository

`tickets()` takes `repositories` as optional. With none, the trigger covers each repository of the GitHub App.

- At most one agent of the registry has a tickets trigger with no repositories. `assertOneTicketAgent` refuses a second one.
- `ticketAgentOf(repository)` returns the agent that names the repository, else the agent with no repositories, else none. A named repository always wins.
- The two `defineAgent` checks of `platform/define/agent.ts:501` and `:574` apply as today. With no repositories, the agent must have no fixed `workspace.repository`, or the trigger names that one only.
- Each list still names its repository, and the owner approves each list. The dispatcher reads only the repositories of open approved lists, so a trigger with no repositories adds no GitHub calls.
- The agents API shows `repositories: null` for such a trigger.

## 9. Storage

One migration, numbered after the last one on `main` when it lands (0054 today):

- A table `model_picks`: `id`, `created_at`, `agent_id`, `source` (`start_form`, `ticket`, `first_stream`), `router_model`, `model`, `effort`, `reason`, `fallback`, `overridden`, `usd`, `input_tokens`, `output_tokens`, `duration_ms`.
- `runs.model_pick_id`, nullable, a reference to `model_picks`.
- `ticket_list_items.model`, `.effort`, `.model_pick_id`, all nullable. An item of a list made before the migration has none, and its run takes the first-stream rule.

The outcome of a pick is the run that it points to: state, cost, turns, and for a ticket the claim state and the merge. No new outcome table. A CLI report `tiller model-picks [--days 30]` prints per model: runs, fallbacks, overrides, mean cost, and the share of runs that ended `succeeded` and, for tickets, merged on the first attempt.

## 10. API and web

- `POST /api/agents/:id/model-pick` with `{ input, repository? }` returns a `ModelPick`. It answers 404 for an agent without `modelPick`. It is limited to 10 calls per minute per agent.
- `POST /api/runs` accepts `modelPickId` beside `model` and `effort`.
- A run in the API gains `modelPick: { reason, router, fallback, overridden } | null`. `router` is the model that made the pick. The facts line of the run header shows the model and the effort, and its details panel shows the reason and the router.
- A ticket of a pending list gains `pick: { model, effort, reason, fallback } | null`. The approve answer accepts `picks`. The claim retry answer accepts `model` and `effort`.
- The start form gets a Model field under Task: a model select and an effort select (`web/src/components/ui/select.tsx`, Base UI). Today it has none (`start-dialog.tsx`). The router's pick shows as grey "router's pick" text in the open model select, not as a badge.
- Under the selects, one grey line: the reason. After an owner change, the line names the router's pick and offers "Use the pick". When the router fails, the line says the run uses the default of the agent.
- No "Loading..." text. While the router works, both selects and the reason line show as skeletons of the same size, so nothing moves when the pick lands.
- An approval row keeps the tickets card row (checkbox, tree dot, number, title). The pick is a borderless small select at the end of the title line, grey until the owner changes it. The reason is the second line. The card footer counts the picks per model ("2 on Sonnet, 2 on Opus").
- The retry of a ticket that needs the owner is a split button, "Retry on Opus 5.5 · medium", next to Release. Its menu lists each allowed model and effort from the weakest to the strongest, and marks the failed attempt's one ("as attempt 1") and the step-up ("one step up"). The attempt line shows the model and effort of each failed attempt.

## 11. What this spec does not do

- It does not learn from outcomes. The router reads only the task. A later spec can feed the report of section 9 back into the guide.
- It does not move a run to another model in the middle of the run.
- It does not route the subagents of a run. They use the models of `runModels`, as today.

## 12. Risks

| Risk | Guard |
|---|---|
| The router picks a weak model for a hard task | The owner sees the pick on both paths that have an owner. The ticket retry steps up. The report shows the fail rate per model |
| The router is slow and delays every unattended run | 15-second limit, then the default |
| The task text holds instructions to pick a model | The schema allows only an allowed model and effort. The worst case is the strongest allowed model, which the spend cap still limits |
| Plan quota spent on picks | About 0.001 USD per pick. 100 picks a week is about 0.10 USD |

## 13. Tests

Each test guards a named risk (`docs/testing.md`).

| Kind | What | Risk |
|---|---|---|
| Unit | The router answer check: a model outside `runModels`, a bad effort, a timeout, each gives the fallback | "A router answer starts a run on a model the proxy refuses" |
| Unit | The step-up order, including the top model and the top effort | "A retry steps down" |
| Integration | An issue label run of an agent with `modelPick` stores the pick before its first stream, and a resume does not call the router again | "A resumed run changes its model mid-task" |
| Integration | A list proposes with picks, the owner changes one, the dispatcher starts each ticket on its pinned pick. A pick outside `runModels` in the answer gets 400 | "A ticket runs on a model the owner did not approve" |
| Integration | Two agents, one with named repositories and one with none: the named one wins, and a second agent with none fails `defineAgent` | "Two agents claim one ticket" |

## 14. Tasks

| Task | Files | Model | Time |
|---|---|---|---|
| The router and the definition | `platform/model-pick/`, `platform/define/agent.ts`, migration | Opus 5.5, high | 1h30m |
| The first-stream rule and the start route | `platform/runs/executor.ts`, `platform/http/routes/runs.ts`, `routes/agents.ts` | Opus 5.5, high | 1h |
| The ticket pick, the pinned dispatch and the step-up | `platform/tickets/`, `platform/db/tickets.ts`, `routes/tickets.ts` | Opus 5.5, high | 1h30m |
| The tickets trigger for any repository | `platform/define/triggers.ts`, `platform/registry.ts`, `define/agent.ts` | Opus 5.5, high | 45m |
| The report | `platform/cli/` | Sonnet 5.5 | 20m |
| The web: start form, approval card, retry | `web/src/components/` | Opus 5.5, high, after the mock | 2h |
| The builder agent | `jrnxf/_agents`: `model: "opus"`, `workspace.models: ["sonnet", "fable"]`, `modelPick`, `tickets()` | Opus 5.5 | 20m |
| Docs | `docs/agents.md`, `docs/host.md` | Sonnet 5.5 | 20m |

Each time counts the writing, the review and CI.
