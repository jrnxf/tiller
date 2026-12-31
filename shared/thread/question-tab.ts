/** A header of the agent is 12 characters or fewer, but no one checks it. */
export function tabLabel(header: string, index: number): string {
  const text = header.trim()
  if (text === "") return `Question ${index + 1}`
  return text.length > 14 ? `${text.slice(0, 13)}…` : text
}
