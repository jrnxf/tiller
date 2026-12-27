# The receive path ends in one function, and the reminder task loses its imports

Status: built in PR NNNN.

Changed from the plan:

- The receiver runs after the signature, the delivery id and the JSON check, but before the claim. Each agent claims a delivery under its own name, and only after its `select` keeps the event. A claim before the receiver would store each ignored event, and a retry would not reach an agent that failed. `webhook.ts` holds the claim as `startOnce`, and a receiver calls it.
- `receiveDelivery` finds the receiver by the name of the route (`receiverOf`), because the receiver also names the headers of the signature, the id and the event. The route and the puller both call `receiveForAgents` of `webhook-agents.ts`, which calls `receiveDelivery`.
- `webhookTrigger` had no user, so it is gone.
- `checkWakeInput` and `checkWakeRepository` are in `platform/reminders/check-wake.ts`, not in `reminder-wake.ts`: the executor imports them through the `remind` tool, and `reminder-wake.ts` imports the executor. `checkReminder` takes the check of a wake as an option, and refuses a wake with none.
- `platform/http/routes/reminders.ts` takes that check in place of the registry (a part of issue 06, item 2).
- `webhook.test.ts` has one new test with no agent, because each old test needs an agent and moved. Issue 15 deletes `webhook-agents.test.ts` and must first keep the tests of `startOnce` (a repeat, a failed start, a failed write of the run id) with a receiver that is no agent. `relay.test.ts` uses agents too.

Wave 2. Spec: [remove the agents in code](../spec.md), section 3, couplings 5 and 6, and section 4, item 5.

## What

The receive path:

1. `platform/triggers/webhook.ts` keeps what stands alone: `signBody`, `verifySignature`, `validateDeliveryId`, the claim of a delivery id (`claimDelivery`, `releaseDelivery` of `platform/db/triggers.ts`) and the types of an outcome.
2. The steps that know an agent move to a new file of the agents in code, `platform/triggers/webhook-agents.ts`: `webhookTrigger`, `checkInput`, `deliver`, `agentSteps`, `sharesTicketLabel`, `proposeLabeledSpec`, the ci-red check and the sub-issue steps.
3. `receiveDelivery` takes one function, the receiver, and calls it after the signature and the claim. The engine passes the steps of item 2. `platform/http/routes/hooks.ts` and the relay puller call the same `receiveDelivery`.
4. `platform/triggers/relay.ts` does not change. It already takes `receive` as an option.

The old reminder task:

5. `lateWords` moves from `platform/triggers/reminder.ts` to a file that stays (`platform/automations/late.ts`), and `act-reminder.ts` and `triggers/automation.ts` import it from there.
6. `handleReminder` takes its wake as an option: a function that starts run B. The engine passes `fireWake`, which moves to a file of the agents in code with `RunRejectedError`, `checkWakeInput` and `checkWakeRepository`. With no wake option, a wake reminder that is due ends as `failed` with the reason "The agents in code are removed.", and a push reminder fires as today.
7. `platform/reminders/check.ts` still takes `Agent` and `reminderTriggerOf` from `define` for the check of a wake (issue 01, "What stays coupled"). Those checks move with item 6. Issue 01 already moved `repositoryPattern` and the HTTP client of the CLI.

## Why

Decision 0022, item 3, keeps the receive path in the repository. Today its receive steps submit runs and tickets, so the path cannot stay while the engine goes. The old reminder task holds a push and a wake in one file, and the wake needs the executor.

The path has no user after the removal: the event triggers of automations read GitHub through the runner (`platform/automations/door.ts`, decision 0023), not through the relay. So "parked" means that the code and the table `webhook_deliveries` stay, and that the puller does not start while no receiver exists (issue 13). A puller that reads the queue and gives each message to a function that does nothing deletes the deliveries with no trace.

## Files

`platform/triggers/webhook.ts`, `platform/triggers/webhook-agents.ts` (new), `platform/triggers/reminder.ts`, `platform/triggers/reminder-wake.ts` (new), `platform/automations/late.ts` (new), `platform/automations/act-reminder.ts`, `platform/triggers/automation.ts`, `platform/reminders/check.ts`, `platform/http/routes/hooks.ts`, `platform/main.ts` (the two call sites), their tests, `scripts/cut-list/products.ts`, `scripts/cut-list/couplings.txt`.

## Acceptance check

- `couplings.txt` has no line for `platform/triggers/webhook.ts`, `platform/triggers/reminder.ts` and `platform/reminders/check.ts`.
- A signed delivery to an agent with a webhook trigger starts one run, and a repeat of its id starts none: the tests of today pass with no change of their asserts.
- `bun preflight` passes.

## Tests

1. New: "a wake reminder that is due after the removal runs again each few minutes for ever". It fires a wake with no wake option and asserts the row state `failed` and one attempt.

None is deleted. The tests of `webhook.test.ts` that cover the agent steps move with the code to `webhook-agents.test.ts`.

## Size

About 500 lines, most of them moved.

## Dependencies

- Issue 01.
- It can run at the same time as issues 03, 04, 08, 09 and 10.

## Step for the owner

Spec section 6, step 6, is due at any time and helps only when a later build reads the relay again. Point the service at the queue that the relay writes to:

1. `bunx wrangler queues list` in the folder `relay/`. It shows the ID of the queue `tiller-relay` and the name of the old queue.
2. Set `CLOUDFLARE_RELAY_QUEUE_ID` in the deploy vault to that ID, and deploy.
3. `bunx wrangler queues delete <the old name>`.

Keep the `tiller-relay` Worker and its queue.
