import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import type { Entry, EntrySourceCount, LibraryScope, Subscription } from "../api/types"
import { useReaderStore } from "../store/reader"
import { TimelinePane } from "./TimelinePane"

beforeEach(() => {
  useReaderStore.setState({ locale: "en-US" })
})

afterEach(() => cleanup())

function makeEntry(overrides: Partial<Entry> = {}): Entry {
  return {
    id: "entry-1",
    feed_id: "feed-1",
    feed_title: "经济研究-CNKI",
    canonical_url: "https://example.com/entry",
    title: "数据流动、数据价值实现与福利效应",
    author: null,
    summary: null,
    published_at: "2026-06-20T00:00:00Z",
    discovered_at: "2026-06-20T00:00:00Z",
    lead_image_url: null,
    tag_ids: [],
    state: {
      is_read: false,
      is_starred: false,
      is_read_later: false,
      updated_at: "2026-06-20T00:00:00Z",
    },
    ...overrides,
  }
}

function makeSubscription(overrides: Partial<Subscription> = {}): Subscription {
  return {
    id: "subscription-1",
    feed_id: "feed-1",
    folder_id: null,
    position: 0,
    title: "经济研究-CNKI",
    icon_url: "https://example.com/icon.png",
    feed_url: "https://example.com/feed.xml",
    site_url: "https://example.com",
    unread_count: 1,
    failure_count: 0,
    last_error_code: null,
    last_error_message: null,
    last_success_at: null,
    view_mode: "standard",
    refresh_policy: "inherit",
    refresh_interval_minutes: 0,
    hide_from_timeline: false,
    created_at: "2026-06-20T00:00:00Z",
    updated_at: "2026-06-20T00:00:00Z",
    ...overrides,
  }
}

function renderPane(options: {
  scope: LibraryScope
  search?: string
  onClearSearch?: () => void
  sourceCounts?: EntrySourceCount[]
  entries: Entry[]
  subscriptions: Subscription[]
  viewMode?: Subscription["view_mode"]
}) {
  return render(
    <TimelinePane
      scope={options.scope}
      search={options.search ?? ""}
      onClearSearch={options.onClearSearch ?? vi.fn()}
      sourceCounts={options.sourceCounts}
      entries={options.entries}
      subscriptions={options.subscriptions}
      selectedEntryID={null}
      viewMode={options.viewMode ?? "standard"}
      isLoading={false}
      isFetchingNext={false}
      hasNextPage={false}
      error={null}
      markReadPending={false}
      refreshPending={false}
      onScopeChange={vi.fn()}
      onSelect={vi.fn()}
      onAdd={vi.fn()}
      onRetry={vi.fn()}
      onLoadMore={vi.fn()}
      onMarkAllRead={vi.fn()}
      onRefresh={vi.fn()}
      onToggleStar={vi.fn()}
    />,
  )
}

const feedScope: LibraryScope = { kind: "feed", id: "feed-1", title: "经济研究-CNKI" }

it("keeps read and starred indicators independent for all four combinations", () => {
  const entries = [false, true].flatMap((is_starred) => [false, true].map((is_read) => {
    const id = `${is_read}-${is_starred}`
    return makeEntry({ id, state: { ...makeEntry().state, is_read, is_starred } })
  }))
  const { container } = renderPane({ scope: feedScope, entries, subscriptions: [makeSubscription()] })
  const rows = container.querySelectorAll(".timeline-entry")
  expect(rows).toHaveLength(4)
  rows.forEach((row, index) => {
    const state = entries[index]!.state
    expect(row.querySelector(".timeline-entry__main")).toHaveAccessibleDescription(state.is_read ? "Read" : "Unread")
    expect(Boolean(row.querySelector(".unread-dot"))).toBe(!state.is_read)
    expect(row.querySelector(".entry-star")).toHaveAttribute("aria-pressed", String(state.is_starred))
    expect(Boolean(row.querySelector(".entry-star--active"))).toBe(state.is_starred)
  })
})

it("applies a per-feed view mode over the global preference", () => {
  const { container } = renderPane({
    scope: feedScope,
    entries: [makeEntry()],
    subscriptions: [makeSubscription({ view_mode: "compact" })],
    viewMode: "standard",
  })
  expect(container.querySelector(".timeline-entry--compact")).not.toBeNull()
  expect(container.querySelector(".timeline-entry--standard")).toBeNull()
})

it("falls back to the global view mode outside a feed scope", () => {
  const { container } = renderPane({
    scope: { kind: "all", title: "All feeds" },
    entries: [makeEntry()],
    subscriptions: [makeSubscription({ view_mode: "compact" })],
    viewMode: "card",
  })
  expect(container.querySelector(".timeline-entry--card")).not.toBeNull()
})

it("keeps the mark-all-read action out of the filter group", () => {
  const { container } = renderPane({
    scope: { kind: "all", title: "All feeds" },
    entries: [makeEntry()],
    subscriptions: [makeSubscription()],
  })
  // 读屏进到这个 group 念出来的必须是"三条筛选"，而不是"四条筛选其中一条不是筛选"。
  const group = container.querySelector('[role="group"][aria-label="Article filters"]')
  expect(group?.querySelectorAll("button")).toHaveLength(3)
  const markRead = container.querySelector<HTMLButtonElement>(".timeline-mark-read")
  expect(markRead).not.toBeNull()
  expect(group?.contains(markRead as Node)).toBe(false)
  expect(
    container.querySelector(".timeline-filterbar__actions")?.contains(markRead as Node),
  ).toBe(true)
  // ≤620 那一档把文字藏掉只留 38px 方盒：没有图标它就是一个空盒子。
  expect(markRead?.querySelector("svg")).not.toBeNull()
  // WCAG 2.5.3：无障碍名字要含得住看得见的那几个字，所以两者必须是同一句。
  expect(markRead?.textContent).toBe("Mark all read")
  expect(markRead?.getAttribute("aria-label")).toBe("Mark all read")
})

it("omits the image element when an entry has no lead image", () => {
  const { container } = renderPane({
    scope: feedScope,
    entries: [makeEntry()],
    subscriptions: [makeSubscription()],
  })
  // Journal entries have no per-entry image; the feed icon must not stand in.
  expect(container.querySelector(".timeline-entry__image")).toBeNull()
  expect(container.querySelector(".timeline-entry--has-image")).toBeNull()
})

it("renders the lead image when one is present", () => {
  const { container } = renderPane({
    scope: feedScope,
    entries: [makeEntry({ lead_image_url: "https://example.com/lead.jpg" })],
    subscriptions: [makeSubscription()],
  })
  expect(container.querySelector(".timeline-entry--has-image > .timeline-entry__main + .timeline-entry__image + .entry-star")).not.toBeNull()
  expect(container.querySelector(".timeline-entry__image img")?.getAttribute("src")).toBe(
    "https://example.com/lead.jpg",
  )
})

it("cleans semicolon-separated authors", () => {
  renderPane({
    scope: feedScope,
    entries: [makeEntry({ author: "李世杰;吴楚豪;" })],
    subscriptions: [makeSubscription()],
  })
  expect(screen.getByText("李世杰 · 吴楚豪")).toBeTruthy()
})

it("shows the feed icon only when the scope spans feeds", () => {
  const { container: feedScoped } = renderPane({
    scope: feedScope,
    entries: [makeEntry()],
    subscriptions: [makeSubscription()],
  })
  expect(feedScoped.querySelector(".timeline-entry__feed-icon")).toBeNull()

  const { container: allScoped } = renderPane({
    scope: { kind: "all", title: "All feeds" },
    entries: [makeEntry()],
    subscriptions: [makeSubscription()],
  })
  expect(allScoped.querySelector(".timeline-entry__feed-icon")).not.toBeNull()
})


it("clears an empty search without showing onboarding or changing scope", () => {
  const onClearSearch = vi.fn()
  renderPane({ scope: feedScope, entries: [], subscriptions: [makeSubscription()], search: "unknown", onClearSearch })
  expect(screen.getByText("No matching articles")).toBeInTheDocument()
  expect(screen.queryByText("Your reading trail starts here")).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }))
  expect(onClearSearch).toHaveBeenCalledOnce()
})

it("offers all articles on an empty day in an existing library", () => {
  renderPane({ scope: { kind: "today", title: "Today" }, entries: [], subscriptions: [makeSubscription()] })
  expect(screen.getByText("No new articles today")).toBeInTheDocument()
  expect(screen.queryByText("Your reading trail starts here")).toBeNull()
})

it("uses all filtered pages instead of the loaded page or library unread counts", () => {
  const { container } = renderPane({ scope: { kind: "today", title: "Today" },
    entries: [makeEntry()], subscriptions: [makeSubscription({ unread_count: 74 })],
    sourceCounts: [{ feed_id: "feed-1", title: "Journal", total: 65, unread: 63 }],
  })
  expect([...container.querySelectorAll(".daily-signal dd")].map(node => node.textContent)).toEqual(["65", "1", "63"])
  expect(container.querySelector(".source-overview__row small")).toHaveTextContent("63")
})
