// The values that the config shares with other code. Kept free of imports, so
// the relay Worker can use this file without loading the service.

export const agentIdPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

// The values of the sandbox settings with no environment variable (M4 6.6,
// 6.9). The config and the executor read them here.

export const sandboxDefaults = {
  /**
   * The memory of all sandboxes that run: 4 at the default limit. Admission
   * counts it. Their parent group holds it plus a small headroom as its
   * hard limit (sandbox/pool.ts).
   */
  memoryTotalMb: 8192,
  /**
   * The days that the volume of an ended run stays, whatever its result: a
   * succeeded run keeps it too, for a follow-up run (interactive session 5.2).
   * A held volume stays past it. Early removal at low disk, when on, can
   * remove a volume sooner.
   */
  keepDays: 7,
  /**
   * The free disk that a new run with a workspace needs. The default disk
   * limit of one workspace is 4 GB, so a run at that limit fits.
   */
  minFreeDiskGb: 4,
}
