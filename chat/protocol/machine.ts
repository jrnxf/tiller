import { z } from "zod"

const bytes = z.number().int().nonnegative()

/**
 * The answer of `GET /v1/machine`: how busy the machine of a runner is now
 * (thread protocol spec 5.31). Each part but `runs` is absent when the runner
 * could not read it, so a reader never shows a 0 for a number that is not
 * known. All sizes are bytes.
 */
export const machineNumbersSchema = z.looseObject({
  /**
   * The turns that run now, on all threads. A turn that waits for an approval
   * counts.
   */
  runs: z.number().int().nonnegative(),
  /**
   * The load averages of the last 1, 5 and 15 minutes, and the processors to
   * compare them with: a load of `cores` keeps each processor busy.
   */
  load: z
    .looseObject({
      one: z.number().nonnegative(),
      five: z.number().nonnegative(),
      fifteen: z.number().nonnegative(),
      cores: z.number().int().positive(),
    })
    .optional(),
  /** `used` leaves out what the system can take back, such as file cache. */
  memory: z.looseObject({ used: bytes, total: bytes.positive() }).optional(),
  /**
   * The disk of the threads: of the volumes that hold the store and the
   * worktrees, the one with less room. `free` is what the user of the runner
   * can still write.
   */
  disk: z.looseObject({ free: bytes, total: bytes.positive() }).optional(),
})

export type MachineNumbers = z.infer<typeof machineNumbersSchema>
