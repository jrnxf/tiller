// Compare two versions of a document.
export function compare(oldText: string, newText: string): { same: boolean } {
  return { same: oldText === newText }
}
