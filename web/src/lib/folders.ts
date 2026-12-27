import type { Folder, Subscription } from "../api/types"

export function groupByFolder<T>(items: T[], parent: (item: T) => string | null) {
  const groups = new Map<string | null, T[]>()
  for (const item of items) {
    const id = parent(item) ?? null
    const group = groups.get(id)
    if (group) group.push(item)
    else groups.set(id, [item])
  }
  return groups
}

// Include the roots. Mark a folder when queued so malformed cycles and
// overlapping roots cannot enqueue a subtree more than once.
export function folderSubtree(children: Map<string | null, Folder[]>, roots: string[]) {
  const found = new Set(roots)
  for (const id of found) {
    for (const child of children.get(id) ?? []) found.add(child.id)
  }
  return found
}

export function resolveAutoTagFeedIDs(
  index: LibraryIndex,
  selectedFolderIDs: string[],
  selectedFeedIDs: string[],
) {
  const selected = new Set(selectedFeedIDs)
  if (!selectedFolderIDs.length) return selected
  const included = folderSubtree(index.children, selectedFolderIDs)
  for (const sub of index.subscriptions) {
    if (sub.folder_id && included.has(sub.folder_id)) selected.add(sub.feed_id)
  }
  return selected
}

// The API stores absolute ranks. Only persist ranks that changed, including
// a cross-folder move whose numeric position stayed the same.
export function reorderedSiblings<T extends { position: number }>(
  items: T[],
  source: T,
  target: T,
  before: boolean,
  parent: (row: T) => string | null,
  name: (row: T) => string,
) {
  if (source === target) return []
  const siblings = items
    .filter((row) => row !== source && parent(row) === parent(target))
    .sort((a, b) => a.position - b.position || name(a).localeCompare(name(b)))
  const index = siblings.indexOf(target)
  if (index < 0) return []
  siblings.splice(index + (before ? 0 : 1), 0, source)
  return siblings.flatMap((item, position) =>
    item.position !== position || parent(item) !== parent(target) ? [{ item, position }] : [],
  )
}

export type LibraryIndex = ReturnType<typeof indexLibrary>

export function indexLibrary(folders: Folder[], subscriptions: Subscription[]) {
  return {
    folders,
    subscriptions,
    byID: new Map(folders.map((folder) => [folder.id, folder])),
    children: groupByFolder(folders, (folder) => folder.parent_id),
    sources: groupByFolder(subscriptions, (source) => source.folder_id),
    byFeed: new Map(subscriptions.map((source) => [source.feed_id, source])),
  }
}

type LibraryRow =
  | { kind: "feed"; item: Subscription; depth: number }
  | {
      kind: "folder"
      item: Folder
      depth: number
      hasChildren: boolean
      unread: number
      expanded: boolean
    }

// Walk once, including hidden descendants. A collapsed branch must never
// reappear as an orphan. Use an explicit stack for deep imported outlines.
export function libraryRows(index: LibraryIndex, open: Record<string, boolean>) {
  const rows: LibraryRow[] = []
  const seen = new Set<string>()
  const appendFeeds = (items: Subscription[], depth: number) => {
    for (const item of items) rows.push({ kind: "feed", item, depth })
  }
  function visit(root: Folder) {
    const stack = [{ folder: root, depth: 0, visible: true }]
    while (stack.length) {
      const { folder, depth, visible } = stack.pop()!
      if (seen.has(folder.id)) continue
      seen.add(folder.id)
      const children = index.children.get(folder.id) ?? []
      const feeds = index.sources.get(folder.id) ?? []
      const expanded = open[folder.id] ?? true
      if (visible) {
        const unread = feeds.reduce(
          (sum, s) => (s.hide_from_timeline ? sum : sum + s.unread_count),
          0,
        )
        rows.push({
          kind: "folder",
          item: folder,
          depth,
          expanded,
          hasChildren: !!(children.length || feeds.length),
          unread,
        })
        if (expanded) appendFeeds(feeds, depth + 1)
      }
      for (let i = children.length - 1; i >= 0; i--)
        stack.push({ folder: children[i]!, depth: depth + 1, visible: visible && expanded })
    }
  }
  appendFeeds(index.sources.get(null) ?? [], 0)
  for (const root of index.children.get(null) ?? []) visit(root)
  for (const folder of index.byID.values()) {
    if (folder.parent_id && !index.byID.has(folder.parent_id)) visit(folder)
  }
  // Only disconnected cycles remain. Expose their controls exactly once.
  for (const folder of index.byID.values()) if (!seen.has(folder.id)) visit(folder)
  return rows
}
