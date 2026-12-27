import { expect, it } from "vitest"

import { makeEntry } from "../test/library"
import { patchReadingPages, readingList } from "./readingList"

const entry = (id: string, read = false) =>
  makeEntry({
    id,
    published_at: "2026-12-04T10:00:00Z",
    feed_id: "j",
    state: { is_read: read, is_starred: false, is_read_later: false, updated_at: "" },
  })

it("keeps the open row in time and ID order after marking read, without changing results", () => {
  const scope = { kind: "feed", title: "Journal", id: "j", state: "unread" } as const
  const rows = [entry("c"), entry("a")]
  const selected = entry("b", true)
  expect(readingList(rows, scope, selected).map((row) => row.id)).toEqual(["c", "b", "a"])
  expect(rows).toHaveLength(2)
  expect(readingList(rows, scope)).toBe(rows)
  expect(readingList(rows, scope, rows[0])).toBe(rows)
  expect(readingList(rows, { ...scope, id: "other" }, selected)).toBe(rows)
  expect(readingList(rows, { kind: "all", title: "All feeds" }, selected)).toBe(rows)
})

it("keeps the final item visible when the user removes its star", () => {
  const selected = entry("a")
  expect(readingList([], { kind: "saved", title: "Saved" }, selected)).toEqual([selected])
  expect(
    readingList([], { kind: "folder", title: "A", id: "1", state: "starred" }, selected),
  ).toEqual([selected])
})

it("applies a page-three read only once to the first page's count and keeps untouched content", () => {
  const chosen = entry("chosen")
  const pages = [
    {
      items: [entry("one")],
      next_cursor: "2",
      source_counts: [
        { feed_id: "j", title: "Journal", total: 3, unread: 3 },
        { feed_id: "k", title: "Other", total: 4, unread: 2 },
      ],
    },
    { items: [entry("two")], next_cursor: "3" },
    { items: [chosen], next_cursor: null },
  ]
  const read = { ...chosen.state, is_read: true }
  const result = patchReadingPages(pages, chosen, read)!
  expect(result.pages[0]?.source_counts?.map((s) => s.unread)).toEqual([2, 2])
  expect(result.pages[0]?.items).toBe(pages[0]?.items)
  expect(result.pages[1]).toBe(pages[1])
  expect(result.pages[2]?.items[0]?.state).toEqual(read)
  expect(result.previous).toBe(chosen.state)
  expect(chosen.state.is_read).toBe(false)
  expect(pages[0]?.source_counts?.[0]?.unread).toBe(3)
  const again = patchReadingPages(result.pages, chosen, read)!
  expect(again.pages[0]).toBe(result.pages[0])
  const reopen = patchReadingPages(again.pages, chosen, chosen.state)!
  expect(reopen.pages[0]?.source_counts?.[0]?.unread).toBe(3)
  expect(patchReadingPages(pages, entry("missing"), read)).toBeNull()
})

it("changes all cached copies without subtracting twice at a page boundary", () => {
  const chosen = entry("chosen")
  const result = patchReadingPages(
    [
      {
        items: [chosen],
        next_cursor: "2",
        source_counts: [{ feed_id: "j", title: "Journal", total: 2, unread: 2 }],
      },
      { items: [chosen], next_cursor: null },
    ],
    chosen,
    { ...chosen.state, is_read: true },
  )!
  expect(result.pages[0]?.source_counts?.[0]?.unread).toBe(1)
  expect(result.pages.every((page) => page.items[0]?.state.is_read)).toBe(true)
})
