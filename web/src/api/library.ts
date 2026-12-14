export class LibraryAccessDeniedError extends Error {}

// Read the installation-local library generation before replaying offline edits.
// This endpoint stays public for pairing, but its generation is usable only once
// the device is authorized and the database is ready.
export async function getLibraryEpoch(signal?: AbortSignal): Promise<string> {
  const response = await fetch("/api/v1/status", {
    signal,
    credentials: "same-origin",
    cache: "no-store",
    headers: { Accept: "application/json" },
  })
  if (response.status === 401 || response.status === 403) throw new LibraryAccessDeniedError("Device access was denied")
  if (!response.ok) throw new Error(`Library status request failed (${response.status})`)
  const status = (await response.json()) as {
    database_ready?: boolean
    device_auth_required?: boolean
    device_authenticated?: boolean
    library_epoch?: unknown
  }
  if (status.device_auth_required && !status.device_authenticated) {
    throw new LibraryAccessDeniedError("Pair this device before replaying offline changes")
  }
  if (!status.database_ready || typeof status.library_epoch !== "string" || !status.library_epoch) {
    throw new Error("The library generation is unavailable; offline changes remain saved")
  }
  return status.library_epoch
}
