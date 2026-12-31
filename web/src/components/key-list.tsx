// The key list (desktop shell spec 5.16, issue 11): ⌘/ and Help › Keyboard
// shortcuts open it. It reads the key table, grouped by place, so a key and
// its line here cannot drift apart.

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Kbd } from "@/components/ui/kbd"
import {
  keyAria,
  keyLabel,
  keyTable,
  type KeyPlace,
  type KeyRow,
} from "@/lib/keys"
import { shell } from "@/lib/shell"

const PLACES: { place: KeyPlace; label: string }[] = [
  { place: "anywhere", label: "Anywhere" },
  { place: "thread", label: "A thread" },
  { place: "review", label: "The review" },
  { place: "full-list", label: "The full list" },
  { place: "palette", label: "The palette" },
]

/** The rows that this app binds: the shell has a menu key for some. */
function rowsOf(place: KeyPlace): KeyRow[] {
  return (keyTable as readonly KeyRow[]).filter(
    (row) =>
      row.places.includes(place) &&
      !(row.browserOnly === true && shell) &&
      !(row.shellOnly === true && !shell),
  )
}

export function KeyList({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-slot="key-list">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription className="sr-only">
            Each key of the app, by the place where it works.
          </DialogDescription>
        </DialogHeader>
        <div className="-mx-1 grid max-h-[min(32rem,70dvh)] scroll-fade-y gap-4 overflow-y-auto px-1">
          {PLACES.map(({ place, label }) => (
            <section key={place} className="grid gap-1">
              <h3 className="text-xs font-medium text-muted-foreground">
                {label}
              </h3>
              <ul className="grid">
                {rowsOf(place).map((row) => (
                  <li
                    key={row.id}
                    data-slot="key-list-row"
                    data-key={row.id}
                    data-menu={row.menu}
                    aria-keyshortcuts={keyAria(row.chord)}
                    className="flex h-7 items-center gap-3 text-sm"
                  >
                    <span className="min-w-0 flex-1 truncate">
                      {row.action}
                    </span>
                    <span className="flex shrink-0 items-center gap-1">
                      {[row.chord, ...(row.also ?? [])].map((chord) => (
                        <Kbd key={keyLabel(chord)}>{keyLabel(chord)}</Kbd>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  )
}
