/**
 * The words that come back stand before the ones in the field. After a second
 * press they are there already.
 */
export const wordsAfter = (words: string, kept: string) =>
  kept.trim() === ""
    ? words
    : kept === words || kept.startsWith(`${words}\n\n`)
      ? kept
      : `${words}\n\n${kept}`
