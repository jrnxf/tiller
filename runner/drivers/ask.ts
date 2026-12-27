/**
 * One question to a provider outside a thread (automations spec 5.13): a
 * prompt, no tools, and the JSON schema of the answer. It gives the parsed
 * answer, and throws on a failure. An abort of `signal` ends the process of
 * the provider too, and the call throws. Nothing of it is saved.
 *
 * It is not on `Driver`, because a driver belongs to one thread.
 * A provider that cannot answer with no tools throws `NoReader`.
 */
export type Ask = (input: {
  prompt: string
  schema: Record<string, unknown>
  signal: AbortSignal
}) => Promise<unknown>

/** This provider reads no sentences now. The message is for the owner. */
export class NoReader extends Error {}
