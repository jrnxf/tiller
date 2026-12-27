import { QueryClient, QueryObserver } from "@tanstack/react-query"
import { expect, test } from "bun:test"

import { refresh } from "./refresh"

// The bug: an automation changes while its list loads. The read in flight
// started before the change, so the page keeps the old row until a reload.
test("a change during a read of a list is read again after it", async () => {
  const client = new QueryClient()
  const answers: ((rows: string[]) => void)[] = []
  const observer = new QueryObserver(client, {
    queryKey: ["automations", "list"],
    queryFn: () => new Promise<string[]>((resolve) => answers.push(resolve)),
  })
  const stop = observer.subscribe(() => undefined)
  expect(answers).toHaveLength(1)

  const done = refresh(client, ["automations"])
  answers[0]?.(["Paused"])
  while (answers.length < 2) await Bun.sleep(0)
  answers[1]?.(["Active"])
  await done
  expect(observer.getCurrentResult().data).toEqual(["Active"])
  stop()
})
