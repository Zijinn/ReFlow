import { useEffect, type Dispatch, type SetStateAction } from "react"

import type { Entry, EntryState } from "../../api/types"
import { keyboardChord } from "../../lib/shortcuts"
import { useReaderStore } from "../../store/reader"

export function useReaderKeys(
  entries: Entry[],
  currentIndex: number,
  mutateState: (entry: Entry, patch: Partial<EntryState>) => void,
  setCommandOpen: Dispatch<SetStateAction<boolean>>,
) {
  const selectedEntry = entries[currentIndex]
  const selectEntry = useReaderStore((state) => state.selectEntry)
  const closeMobileReader = useReaderStore((state) => state.closeMobileReader)
  const shortcuts = useReaderStore((state) => state.shortcuts)
  const appView = useReaderStore((state) => state.appView)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // A modal dialog owns the keyboard while it is open: Escape must close
      // the dialog, not the mobile reader behind it, and article shortcuts
      // must not fire through it.
      if (event.defaultPrevented || document.querySelector('[role="dialog"][data-state="open"]'))
        return
      const chord = keyboardChord(event)
      if (chord === shortcuts.palette) {
        event.preventDefault()
        setCommandOpen((open) => !open)
        return
      }
      // Reader-only shortcuts stay in the reader view: in the workbench the
      // library DOM is hidden, so j/k/i/u would silently operate on
      // background articles and search would focus an invisible input.
      if (appView !== "reader") return
      const target = event.target
      if (
        target instanceof Element &&
        target.matches("input, textarea, select, [contenteditable='true']")
      )
        return
      if (chord === shortcuts.search) {
        event.preventDefault()
        document.querySelector<HTMLInputElement>("#library-search")?.focus()
      } else if (chord === shortcuts.next && entries.length > 0) {
        event.preventDefault()
        selectEntry(entries[Math.min(entries.length - 1, currentIndex + 1)]!.id)
      } else if (chord === shortcuts.previous && entries.length > 0) {
        event.preventDefault()
        selectEntry(entries[Math.max(0, currentIndex - 1)]!.id)
      } else if (event.key === "Escape") {
        closeMobileReader()
      } else if (chord === shortcuts.toggleStar && selectedEntry) {
        event.preventDefault()
        mutateState(selectedEntry, { is_starred: !selectedEntry.state.is_starred })
      } else if (chord === shortcuts.toggleRead && selectedEntry) {
        event.preventDefault()
        mutateState(selectedEntry, { is_read: !selectedEntry.state.is_read })
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [
    appView,
    closeMobileReader,
    setCommandOpen,
    entries,
    mutateState,
    selectEntry,
    selectedEntry,
    currentIndex,
    shortcuts,
  ])
}
