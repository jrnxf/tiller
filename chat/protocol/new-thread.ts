// What a runner takes for a new thread (protocol spec 5.28): `GET
// /v1/new-thread` at the door. On the Mac, the page reads the same facts from
// `GET /v1/providers` and `GET /v1/repositories` of the socket.
import { z } from "zod"

import { providerInfoSchema } from "./providers"
import { repositorySchema } from "./repositories"

export const newThreadFactsSchema = z.looseObject({
  /**
   * The providers with their models and permission modes. No `agent`: the
   * command of an ACP agent stays on the Mac.
   */
  providers: z.array(providerInfoSchema),
  /**
   * The folders with their trust marks. The steps of a setup script stay on
   * the Mac, so `setup.steps` is empty.
   */
  repositories: z.array(repositorySchema),
  /**
   * "Paired devices may add folders" is on, so the door takes a new folder
   * (runner spec 5.11). An older runner leaves it out, and takes none.
   */
  addFolders: z.boolean().optional(),
})
export type NewThreadFacts = z.infer<typeof newThreadFactsSchema>

/** `facts` is null when the runner is away or too old to say. */
export const newThreadAnswerSchema = z.looseObject({
  facts: newThreadFactsSchema.nullable(),
})
export type NewThreadAnswer = z.infer<typeof newThreadAnswerSchema>
