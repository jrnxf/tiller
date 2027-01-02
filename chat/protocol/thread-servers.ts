// The web servers that run in the folder of a thread, such as the dev server
// that its agent started (thread protocol 5.33):
// `GET /v1/threads/:thread/servers`.
import { z } from "zod"

export const threadServerSchema = z.looseObject({
  /** The port on the loopback address of the machine of the runner. */
  port: z.number().int().min(1).max(65_535),
  /** The server speaks https only. */
  https: z.boolean().optional(),
  /** What started it, as the owner types it: "bun run dev". */
  command: z.string().min(1).optional(),
})
export type ThreadServer = z.infer<typeof threadServerSchema>

/** `servers` is empty for a thread with no folder that the runner knows. */
export const threadServersAnswerSchema = z.looseObject({
  servers: z.array(threadServerSchema),
})
