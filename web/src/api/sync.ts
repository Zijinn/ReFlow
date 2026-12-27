import type {
  Device,
  Job,
  ListResponse,
  SyncAccount,
  SyncCredentials,
  SyncProvider,
  SyncProviderID,
} from "./types"

import { request } from "./http"

export async function pairDevice(input: {
  code: string
  name: string
  platform: Device["platform"]
}): Promise<Device> {
  const response = await request<{ device: Device; token: string }>("/api/v1/devices/pair", {
    method: "POST",
    body: JSON.stringify(input),
  })
  return response.device
}

export function listDevices(signal?: AbortSignal): Promise<ListResponse<Device>> {
  return request<ListResponse<Device>>("/api/v1/devices", { signal })
}

export function createPairingCode(): Promise<{ code: string; expires_at: string }> {
  return request<{ code: string; expires_at: string }>("/api/v1/devices/pairing-code", {
    method: "POST",
  })
}

export function revokeDevice(deviceID: string): Promise<void> {
  return request<void>(`/api/v1/devices/${encodeURIComponent(deviceID)}`, { method: "DELETE" })
}

export interface CreateSyncAccountInput {
  provider: SyncProviderID
  name: string
  endpoint: string
  credentials: SyncCredentials
  enabled?: boolean
  allow_private_network: boolean
  sync_interval_minutes: number
}

export type UpdateSyncAccountInput = Partial<
  Pick<
    SyncAccount,
    "name" | "endpoint" | "enabled" | "allow_private_network" | "sync_interval_minutes"
  >
> & { credentials?: SyncCredentials }

export interface TestSyncConnectionInput {
  account_id?: string
  provider: SyncProviderID
  endpoint: string
  credentials: SyncCredentials
  allow_private_network: boolean
}

export interface SyncConnectionTestResult {
  ok: boolean
  endpoint: string
}

export function listSyncProviders(signal?: AbortSignal): Promise<ListResponse<SyncProvider>> {
  return request<ListResponse<SyncProvider>>("/api/v1/sync/providers", { signal })
}

export function listSyncAccounts(signal?: AbortSignal): Promise<ListResponse<SyncAccount>> {
  return request<ListResponse<SyncAccount>>("/api/v1/sync/accounts", { signal })
}

export function createSyncAccount(input: CreateSyncAccountInput): Promise<SyncAccount> {
  return request<SyncAccount>("/api/v1/sync/accounts", {
    method: "POST",
    body: JSON.stringify(input),
  })
}

export function updateSyncAccount(
  accountID: string,
  patch: UpdateSyncAccountInput,
): Promise<SyncAccount> {
  return request<SyncAccount>(`/api/v1/sync/accounts/${encodeURIComponent(accountID)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  })
}

export function testSyncConnection(
  input: TestSyncConnectionInput,
): Promise<SyncConnectionTestResult> {
  return request<SyncConnectionTestResult>("/api/v1/sync/accounts/test", {
    method: "POST",
    body: JSON.stringify(input),
  })
}

export function deleteSyncAccount(accountID: string): Promise<void> {
  return request<void>(`/api/v1/sync/accounts/${encodeURIComponent(accountID)}`, {
    method: "DELETE",
  })
}

export function runSyncAccount(
  accountID: string,
  mode: "auto" | "push" | "pull" = "auto",
): Promise<Job> {
  return request<Job>(`/api/v1/sync/accounts/${encodeURIComponent(accountID)}/sync?mode=${mode}`, {
    method: "POST",
  })
}

interface Difference {
  table: string
  local: number
  remote: number
  changed: number
}

export function previewDifferences(account: string, signal?: AbortSignal) {
  return request<ListResponse<Difference>>(
    `/api/v1/sync/accounts/${encodeURIComponent(account)}/differences`,
    { signal, cache: "no-store" },
  )
}
