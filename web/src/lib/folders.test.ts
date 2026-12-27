import { describe, expect, it } from "vitest"
import type { Folder } from "../api/types"
import { makeSubscription } from "../test/library"
import {
  folderSubtree,
  indexLibrary,
  libraryRows,
  reorderedSiblings,
  resolveAutoTagFeedIDs,
} from "./folders"

const folder = (id: string, parent_id: string | null = null): Folder => ({
  id,
  name: id,
  parent_id,
  position: 0,
  created_at: "",
  updated_at: "",
})
const feed = (id: string, parent: string | null = null, hidden = false) =>
  makeSubscription({
    id,
    feed_id: id,
    folder_id: parent,
    unread_count: 2,
    hide_from_timeline: hidden,
  })

describe("library hierarchy", () => {
  it("does not re-emit nested rows when siblings share an already visited parent", () => {
    const folders = [
      folder("a"),
      folder("b", "a"),
      folder("c", "a"),
      folder("d", "b"),
      folder("e", "b"),
    ]
    const index = indexLibrary(folders, [
      feed("outside"),
      feed("first", "b"),
      feed("hidden", "b", true),
      feed("last", "d"),
    ])
    const rows = libraryRows(index, { b: false })
    expect(rows.map((r) => r.item.id)).toEqual(["outside", "a", "b", "c"])
    expect(rows[2]).toMatchObject({ depth: 1, expanded: false, unread: 2, hasChildren: true })
    expect(libraryRows(index, {}).map((r) => r.item.id)).toEqual([
      "outside",
      "a",
      "b",
      "first",
      "hidden",
      "d",
      "last",
      "e",
      "c",
    ])
  })
  it("terminates on broken ancestry and self-references", () => {
    const folders = [
      folder("a", "b"),
      folder("b", "a"),
      folder("self", "self"),
      folder("lost", "deleted"),
      folder("child", "lost"),
    ]
    const index = indexLibrary(folders, [feed("one", "b")])
    const rows = libraryRows(index, {})
    expect(rows.map((r) => r.item.id).sort()).toEqual(["a", "b", "child", "lost", "one", "self"])
    expect([...folderSubtree(index.children, ["a", "b"])]).toEqual(["a", "b"])
  })
  it("handles 10,000 reverse-ordered levels without recursion", () => {
    const count = 10000
    const folders = Array.from({ length: count }, (_, i) =>
      folder(String(i), i === 0 ? null : String(i - 1)),
    ).reverse()
    const subs = [feed("included", String(count - 1)), feed("outside")]
    const index = indexLibrary(folders, subs)
    expect(libraryRows(index, {}).at(-1)?.depth).toBe(count)
    expect(libraryRows(index, { "0": false })).toHaveLength(2)
    expect([...resolveAutoTagFeedIDs(index, ["0", "10"], ["explicit"])]).toEqual([
      "explicit",
      "included",
    ])
  })
  it("emits only changed positions and includes same-rank moves between parents", () => {
    const rows = ["a", "b", "c", "d"].map((name, position) => ({ ...folder(name), position }))
    const changes = (a: Folder, b: Folder, before: boolean) =>
      reorderedSiblings(
        rows,
        a,
        b,
        before,
        (f) => f.parent_id,
        (f) => f.name,
      )
    expect(changes(rows[0]!, rows[1]!, true)).toEqual([])
    expect(changes(rows[2]!, rows[1]!, true).map((c) => [c.item.id, c.position])).toEqual([
      ["c", 1],
      ["b", 2],
    ])
    const cross = folder("incoming", "another")
    expect(changes(cross, rows[0]!, true)[0]).toEqual({ item: cross, position: 0 })
    expect(rows.map((f) => f.id)).toEqual(["a", "b", "c", "d"])
  })
})
