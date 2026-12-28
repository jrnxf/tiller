// The messages of an SSE body (the HTML event stream format), read from a
// `fetch` answer. The shared core reads no stream with `EventSource`
// (desktop shell rule 5): a `fetch` sends the headers of the protocol and
// reads the status and the body of a refusal.

export type SseMessage = { event: string; id: string | null; data: string }

/** The value of a field line: the text after the colon, less one space. */
function valueOf(line: string, colon: number): string {
  const value = line.slice(colon + 1)
  return value.startsWith(" ") ? value.slice(1) : value
}

/** One message from its lines, or null for a message with no data. */
function messageOf(block: string): SseMessage | null {
  let event = "message"
  let id: string | null = null
  const data: string[] = []
  for (const line of block.split("\n")) {
    if (line === "" || line.startsWith(":")) continue
    const colon = line.indexOf(":")
    const field = colon === -1 ? line : line.slice(0, colon)
    const value = colon === -1 ? "" : valueOf(line, colon)
    if (field === "event") event = value
    else if (field === "id") id = value
    else if (field === "data") data.push(value)
  }
  return data.length === 0 ? null : { event, id, data: data.join("\n") }
}

/**
 * Each message of an SSE body, in its order. A cut last message is dropped.
 * `heard` runs for each part of the body, so for a keepalive too.
 */
export async function* sseMessages(
  body: NonNullable<Response["body"]>,
  heard?: () => void,
): AsyncGenerator<SseMessage> {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ""
  // A chunk that ended in CR: an LF at the start of the next chunk is the
  // rest of one CRLF, not a second line end. An empty chunk keeps it.
  let skipLf = false
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) return
      heard?.()
      let text = chunk.value
      if (text === "") continue
      // CRLF, a lone CR and LF each end a line (the SSE standard), as a
      // browser EventSource reads them.
      if (skipLf && text.startsWith("\n")) text = text.slice(1)
      skipLf = text.endsWith("\r")
      buffer += text.replaceAll("\r\n", "\n").replaceAll("\r", "\n")
      for (;;) {
        const cut = buffer.indexOf("\n\n")
        if (cut === -1) break
        const message = messageOf(buffer.slice(0, cut))
        buffer = buffer.slice(cut + 2)
        if (message !== null) yield message
      }
    }
  } finally {
    // The reader holds the lock of the body, so the cancel goes through it.
    await reader.cancel().catch(() => undefined)
  }
}
