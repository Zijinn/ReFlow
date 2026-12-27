import type { Entry, EntryPage, EntryState, LibraryScope } from "../api/types"

// Reading an unread article or removing its star changes membership. Keep the
// open article in its original chronological position until the reader closes
// or moves on. Do not modify the server's filtered page or its totals.
export function readingList(rows: Entry[], scope: LibraryScope, open?: Entry): Entry[] {
  if (!open) return rows
  const state =
    scope.kind === "unread"
      ? "unread"
      : scope.kind === "saved"
        ? "starred"
        : "state" in scope
          ? scope.state
          : undefined
  const leftFilter =
    state === "unread" ? open.state.is_read : state === "starred" && !open.state.is_starred
  if (
    !leftFilter ||
    (scope.kind === "feed" && scope.id !== open.feed_id) ||
    rows.some((row) => row.id === open.id)
  )
    return rows
  const position = rows.findIndex(
    (row) =>
      row.published_at < open.published_at ||
      (row.published_at === open.published_at && row.id < open.id),
  )
  return position < 0
    ? [...rows, open]
    : [...rows.slice(0, position), open, ...rows.slice(position)]
}

// Only replace pages that contain this entry. The first page owns the totals
// for the entire query, even when the selected entry is on a later page.
export function patchReadingPages(pages: EntryPage[], entry: Entry, state: EntryState) {
  let previous: EntryState | undefined
  let updated: EntryPage[] | undefined
  for (const [pageIndex, page] of pages.entries()) {
    const index = page.items.findIndex((item) => item.id === entry.id)
    if (index < 0) continue
    const row = page.items[index]!
    previous ??= row.state
    const items = page.items.slice()
    items[index] = { ...row, state }
    updated ??= pages.slice()
    updated[pageIndex] = { ...page, items }
  }
  if (!updated || !previous) return null
  const delta = Number(previous.is_read) - Number(state.is_read)
  const first = updated[0]
  if (delta && first?.source_counts) {
    const counts = first.source_counts.map((source) =>
      source.feed_id === entry.feed_id
        ? { ...source, unread: Math.max(0, source.unread + delta) }
        : source,
    )
    updated[0] = { ...first, source_counts: counts }
  }
  return { pages: updated, previous }
}
