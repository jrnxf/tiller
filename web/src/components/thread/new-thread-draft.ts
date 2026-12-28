// The words of the new thread page. They stay when the owner leaves the page
// and comes back.
let draft = ""

export const newThreadDraft = {
  read: () => draft,
  write(text: string) {
    draft = text
  },
}
