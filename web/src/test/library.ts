import type { Entry, Subscription } from "../api/types"

export function makeEntry(overrides: Partial<Entry> = {}): Entry {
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

export function makeSubscription(overrides: Partial<Subscription> = {}): Subscription {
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
