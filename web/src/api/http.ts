interface Problem {
  title?: string
  detail?: string
  code?: string
  request_id?: string
}

export class APIError extends Error {
  readonly status: number
  readonly code?: string
  readonly requestID?: string

  constructor(status: number, message: string, problem?: Problem) {
    super(message)
    this.name = "APIError"
    this.status = status
    this.code = problem?.code
    this.requestID = problem?.request_id
  }
}

// Device auth travels in the HttpOnly `reflow_device` cookie. Remove the old
// readable copy so an XSS cannot lift a long-lived bearer token from localStorage.
try {
  if (typeof localStorage !== "undefined") localStorage.removeItem("reflow-device-token")
} catch {
  // Storage can be blocked for opaque origins; the cookie still authenticates.
}

// File transfers keep their own Content-Type and response format. The JSON
// and file clients share cookies, error details and request identifiers.
export async function checkedResponse(path: string, init: RequestInit, fallback?: string) {
  const response = await fetch(path, { ...init, credentials: "same-origin" })
  if (response.ok) return response
  const problem = (await response.json().catch(() => undefined)) as Problem | undefined
  throw new APIError(
    response.status,
    problem?.detail ??
      fallback ??
      problem?.title ??
      `Request failed with status ${response.status}`,
    problem,
  )
}

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  headers.set("Accept", "application/json")
  if (init.body && typeof init.body === "string") headers.set("Content-Type", "application/json")
  const response = await checkedResponse(path, { ...init, headers })
  if (response.status === 204) return undefined as T
  return (await response.json()) as T
}
