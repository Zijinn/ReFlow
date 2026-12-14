import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"

import { OfflineReader } from "./OfflineReader"
import { useReaderStore } from "../store/reader"

vi.mock("../offline/database", () => ({
  listOfflineArticles: () => Promise.resolve([{ key: "entry:one:English", epoch: "local", title: "Cached paper", feedTitle: "Journal", updatedAt: 1 }]),
  readOfflineArticle: () => Promise.resolve({ sanitized_html: "<p>Cached paragraph</p>", summary: "" }),
  subscribeOfflineChanges: () => () => {},
}))

afterEach(() => { cleanup(); vi.restoreAllMocks() })

it("can open cached text without a network request and retries when connectivity returns", async () => {
  useReaderStore.setState({ locale: "en-US" })
  const fetch = vi.spyOn(globalThis, "fetch")
  const retry = vi.fn()
  render(<OfflineReader retry={retry} retrying={false} />)
  fireEvent.click(await screen.findByRole("button", { name: /Cached paper/ }))
  expect(await screen.findByText("Cached paragraph")).toBeVisible()
  expect(fetch).not.toHaveBeenCalled()
  fireEvent(window, new Event("online"))
  expect(retry).toHaveBeenCalledOnce()
})
