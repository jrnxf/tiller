// What an ACP call says about itself besides its title. A title is the
// agent's own words, so a request with only a title tells the owner nothing
// that an Approve could rest on: the driver denies it with no card.
import type {
  ToolCall,
  ToolCallContent,
  ToolCallUpdate,
} from "@agentclientprotocol/sdk"

/** The keys of a raw input that can hold the title once more. */
export const TITLE_KEYS = ["title", "description"]

/** The title with no backticks around it: an agent can write a command so. */
export function bare(title: string): string {
  return title.length > 2 && title.startsWith("`") && title.endsWith("`")
    ? title.slice(1, -1).trim()
    : title
}

/** True for a text with no word, and for the title once more. */
function saysNothing(text: string, title: string): boolean {
  const said = text.trim()
  return said === "" || said === title || said === bare(title)
}

/**
 * True when a raw input holds a value: a text, a number or a yes or no, at
 * any level. The title once more counts only under a key that says that it
 * is one: a command that is also the title is a detail. It walks with a list
 * of its own, as an input can nest too deep for a recursion.
 */
export function inputSays(raw: unknown, title: string): boolean {
  const said = title.trim()
  if (typeof raw === "string") return !saysNothing(raw, said)
  const left: unknown[] = [raw]
  while (left.length > 0) {
    const value = left.pop()
    if (value === null || value === undefined) continue
    if (typeof value === "string") {
      if (value.trim() !== "") return true
    } else if (Array.isArray(value)) {
      for (const item of value) left.push(item)
    } else if (typeof value === "object") {
      for (const [key, item] of Object.entries(value)) {
        const again =
          TITLE_KEYS.includes(key) &&
          typeof item === "string" &&
          saysNothing(item, said)
        if (!again) left.push(item)
      }
    } else return true
  }
  return false
}

function itemSays(item: ToolCallContent, title: string): boolean {
  switch (item.type) {
    case "diff":
      return [item.path, item.oldText, item.newText].some(Boolean)
    case "terminal":
      return item.terminalId !== ""
    case "content":
      return (
        item.content.type !== "text" || !saysNothing(item.content.text, title)
      )
    // In doubt, the card shows it.
    default:
      return true
  }
}

export function contentSays(
  content: ToolCall["content"] | null,
  title: string,
): boolean {
  const said = title.trim()
  return (content ?? []).some((item) => itemSays(item, said))
}

export function locationsSay(locations: ToolCallUpdate["locations"]): boolean {
  return (locations ?? []).some(({ path }) => path.trim() !== "")
}
