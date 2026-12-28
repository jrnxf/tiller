// The name of a tool in the stored events is its SDK name
// (`mcp__server__tool`). An app shows the name of its definition
// (`server.tool`), so the rules of both live in the protocol.

// The SDK accepts tool names that match ^[a-zA-Z0-9_-]{1,64}$.
const sdkNameLimit = 64
const sdkPrefix = "mcp__"
const separator = "__"

// A part is lowercase letters and digits in groups that a single "-" or "_"
// joins. A group cannot be empty, so a part never holds "__" and never starts
// or ends with a separator. That keeps the "__" in the SDK name unambiguous.
const partPattern = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/

export type ToolName = `${string}.${string}`

function invalid(name: string, reason: string): Error {
  return new Error(`Invalid tool name "${name}": ${reason}`)
}

function assertToolName(name: string): asserts name is ToolName {
  const parts = name.split(".")
  if (parts.length !== 2) {
    throw invalid(name, 'it must have the form "server.tool" with one dot')
  }
  for (const part of parts) {
    if (!partPattern.test(part)) {
      throw invalid(
        name,
        "each part must use lowercase letters and digits, with single - or _ between groups",
      )
    }
  }
  // The dot of the name becomes the separator.
  const length = sdkPrefix.length + name.length - 1 + separator.length
  if (length > sdkNameLimit) {
    throw invalid(
      name,
      `the SDK name is ${length} characters and the limit is ${sdkNameLimit}`,
    )
  }
}

export function fromSdkName(sdkName: string): ToolName {
  const fail = () =>
    new Error(`"${sdkName}" is not an SDK name of the form mcp__server__tool`)
  if (!sdkName.startsWith(sdkPrefix)) throw fail()
  const parts = sdkName.slice(sdkPrefix.length).split(separator)
  if (parts.length !== 2) throw fail()
  const name = `${parts[0]}.${parts[1]}`
  try {
    assertToolName(name)
  } catch {
    throw fail()
  }
  return name
}
