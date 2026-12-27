import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import * as api from "../api/client"
import type { Subscription } from "../api/types"
import { indexLibrary } from "../lib/folders"
import { makeSubscription } from "../test/library"
import { isStale, needsAttention } from "../lib/feedHealth"
import { useReaderStore } from "../store/reader"
import { SubscriptionHealth } from "./SubscriptionHealth"

function journal(id: string, options: Partial<Subscription> = {}): Subscription {
  return makeSubscription({
    id,
    feed_id: id,
    title: "Journal " + id,
    failure_count: 0,
    last_success_at: new Date().toISOString(),
    latest_published_at: "2015-11-01T00:00:00Z",
    ...options,
  })
}
const backup = {
  provider: "crossref",
  enabled: false,
  active: false,
  last_checked_at: null,
  last_success_at: null,
  last_error: null,
} as const
const linked = journal("wiley", { latest_published_at: new Date().toISOString() })
const sources = [
  linked,
  journal("older", {
    supplement: { ...backup, provider: "wiley", existing_feed_id: linked.feed_id },
  }),
  journal("supported", {
    supplement: backup,
    failure_count: 12,
    last_error_message: "http_error (HTTP 503)",
  }),
  journal("unsupported"),
]
function setup() {
  const select = vi.fn()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <SubscriptionHealth index={indexLibrary([], sources)} onSelect={select} onClose={vi.fn()} />
    </QueryClientProvider>,
  )
  return select
}
beforeEach(() => useReaderStore.setState({ locale: "en-US" }))
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it("distinguishes an old article date from successful polling and unknown dates", () => {
  const now = Date.parse("2026-12-25T00:00:00Z")
  expect(isStale(sources[1]!, now)).toBe(true)
  expect(isStale(journal("new", { latest_published_at: null }), now)).toBe(false)
  expect(isStale(journal("bad", { latest_published_at: "not a date" }), now)).toBe(false)
  expect(needsAttention(journal("failed", { failure_count: 1, latest_published_at: null }))).toBe(
    true,
  )
})

it("opens the existing Wiley subscription and excludes it from batch enrollment", async () => {
  const patch = vi.spyOn(api, "updateFeed").mockResolvedValue(sources[2]!)
  const refresh = vi
    .spyOn(api, "refreshFeed")
    .mockResolvedValue({} as Awaited<ReturnType<typeof api.refreshFeed>>)
  const select = setup()
  fireEvent.click(screen.getByRole("button", { name: "Open Wiley feed" }))
  expect(select).toHaveBeenCalledWith(linked)
  fireEvent.click(screen.getByRole("button", { name: "Enable 1 supplements" }))
  await waitFor(() => expect(refresh).toHaveBeenCalledWith("supported"))
  expect(patch).toHaveBeenCalledExactlyOnceWith("supported", { supplement_enabled: true })
  expect(refresh).toHaveBeenCalledTimes(1)
})

it("reports a failed opt-in without triggering refresh", async () => {
  vi.spyOn(api, "updateFeed").mockRejectedValue(new Error("unsupported"))
  const refresh = vi.spyOn(api, "refreshFeed")
  setup()
  fireEvent.click(screen.getByRole("button", { name: /Enable & refresh/ }))
  await screen.findByText(/1 incomplete/)
  expect(refresh).not.toHaveBeenCalled()
})

it("keeps the old primary date visible after a recent supplement", () => {
  expect(
    isStale(
      journal("supplemented", {
        primary_published_at: "2015-10-31T16:00:00Z",
        latest_published_at: "2026-12-15T16:00:00Z",
      }),
      Date.parse("2026-12-25T00:00:00Z"),
    ),
  ).toBe(true)
})
