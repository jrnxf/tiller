// The words of the new thread page. They stay when the owner leaves the page
// and comes back. The composer of a thread whose first message the owner takes
// back from the hub puts them here: no Mac made that thread, so it goes.
let draft = ""

export const newThreadDraft = {
  read: () => draft,
  write(text: string) {
    draft = text
  },
}
