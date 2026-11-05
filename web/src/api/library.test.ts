import { afterEach, describe, expect, it, vi } from "vitest"

import { getLibraryEpoch } from "./library"

afterEach(() => vi.unstubAllGlobals())

describe("getLibraryEpoch", () => {
  it("reads a ready authorized status without caching the response", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      database_ready: true, device_authenticated: true, library_epoch: "epoch-1",
    })))
    vi.stubGlobal("fetch", fetcher)
    expect(await getLibraryEpoch()).toBe("epoch-1")
    expect(fetcher).toHaveBeenCalledWith("/api/v1/status", expect.objectContaining({
      credentials: "same-origin", cache: "no-store",
    }))
  })

  it("does not authorize replay against an unpaired or unavailable library", async () => {
    for (const status of [
      { database_ready: true, device_auth_required: true, device_authenticated: false, library_epoch: "a" },
      { database_ready: false, library_epoch: "a" },
      { database_ready: true },
      { database_ready: true, library_epoch: "" },
    ]) {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(status))))
      await expect(getLibraryEpoch()).rejects.toThrow()
    }
  })

  it("retains a failed status request as an error rather than assuming a generation", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("unavailable", { status: 503 })))
    await expect(getLibraryEpoch()).rejects.toThrow("503")
  })
})
