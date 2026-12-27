import * as Dialog from "@radix-ui/react-dialog"
import {
  AppleLogo,
  CheckCircle,
  CircleNotch,
  CloudArrowDown,
  CloudArrowUp,
  PlugsConnected,
  X,
} from "@phosphor-icons/react"
import { type FormEvent, useMemo, useRef, useState } from "react"

import {
  APIError,
  type CreateSyncAccountInput,
  type SyncConnectionTestResult,
  type TestSyncConnectionInput,
} from "../api/client"
import type { SyncAccount, SyncCredentials, SyncProvider, SyncProviderID } from "../api/types"
import { useTranslation } from "../lib/i18n"

interface SyncAccountDialogProps {
  open: boolean
  providers: SyncProvider[]
  account?: SyncAccount
  initialProvider?: SyncProviderID
  pending: boolean
  error: Error | null
  onOpenChange: (open: boolean) => void
  onSave: (input: CreateSyncAccountInput) => void
  onTest: (input: TestSyncConnectionInput) => Promise<SyncConnectionTestResult>
}

const defaultEndpoints: Partial<Record<SyncProviderID, string>> = {
  feedbin: "https://api.feedbin.com",
}

type ConnectionState =
  | { status: "idle" }
  | { status: "pending" }
  | { status: "success"; endpoint: string }
  | { status: "error"; message: string }

type Credentials = Required<SyncCredentials>

const blankCredentials: Credentials = { username: "", password: "", token: "", api_key: "" }
function authMethod(provider: SyncProviderID) {
  switch (provider) {
    case "icloud":
      return "none"
    case "fever":
      return "apiKey"
    case "feedbin":
    case "nextcloud_news":
    case "webdav":
      return "basic"
    default:
      return "tokenOrUser"
  }
}

function canSave(provider: SyncProviderID, credentials: Credentials, editing: boolean) {
  if (editing || provider === "icloud" || provider === "webdav") return true
  switch (authMethod(provider)) {
    case "apiKey":
      return !!credentials.api_key.trim()
    case "basic":
      return !!credentials.username.trim()
    default:
      return !!credentials.token.trim() || !!credentials.username.trim()
  }
}

function CredentialFields({
  provider,
  credentials,
  editing,
  change,
}: {
  provider: SyncProviderID
  credentials: Credentials
  editing: boolean
  change: (key: keyof Credentials, value: string) => void
}) {
  const { t } = useTranslation()
  const method = authMethod(provider)
  const field = (key: keyof Credentials, label: string, autocomplete: string) => {
    const id = "sync-" + key.replace("_", "-")
    return (
      <>
        <label className="field-label" htmlFor={id}>
          {t(label)}
        </label>
        <input
          className="text-input"
          id={id}
          type={key === "username" ? "text" : "password"}
          autoComplete={autocomplete}
          value={credentials[key]}
          placeholder={editing ? t("leaveBlankToKeep") : undefined}
          onChange={(event) => change(key, event.target.value)}
        />
      </>
    )
  }
  if (method === "none") return null
  if (method === "apiKey") return field("api_key", "apiKey", "off")
  return (
    <>
      {method === "tokenOrUser" && field("token", "accessToken", "off")}
      {field("username", "username", "username")}
      {field(
        "password",
        provider === "webdav" ? "passwordOrAppPassword" : "password",
        "current-password",
      )}
    </>
  )
}

export function SyncAccountDialog(props: SyncAccountDialogProps) {
  const { t } = useTranslation()
  const editing = props.account !== undefined
  const fallbackProvider =
    props.account?.provider ?? props.initialProvider ?? props.providers[0]?.id ?? "webdav"
  const [provider, setProvider] = useState<SyncProviderID>(fallbackProvider)
  const [name, setName] = useState(props.account?.name ?? "")
  const [endpoint, setEndpoint] = useState(
    props.account?.endpoint ?? defaultEndpoints[fallbackProvider] ?? "",
  )
  const [draft, setDraft] = useState(blankCredentials)
  const { username, password, token, api_key: apiKey } = draft
  const [interval, setInterval] = useState(props.account?.sync_interval_minutes ?? 30)
  const [allowPrivate, setAllowPrivate] = useState(props.account?.allow_private_network ?? false)
  const [connection, setConnection] = useState<ConnectionState>({ status: "idle" })
  const testGeneration = useRef(0)
  const invalidateConnectionTest = () => {
    testGeneration.current++
    setConnection({ status: "idle" })
  }
  const providerName = useMemo(
    () => props.providers.find((item) => item.id === provider)?.name ?? provider,
    [props.providers, provider],
  )
  const isWebDAV = provider === "webdav"
  const isICloud = provider === "icloud"

  const changeProvider = (value: SyncProviderID) => {
    setProvider(value)
    setEndpoint(defaultEndpoints[value] ?? "")
    setName("")
    setDraft(blankCredentials)
    invalidateConnectionTest()
  }
  const applyNutstore = () => {
    setName(t("nutstore"))
    setEndpoint(nutstoreURL)
    invalidateConnectionTest()
  }
  const credentials = (): SyncCredentials => ({
    username: username.trim() || undefined,
    password: password || undefined,
    token: token.trim() || undefined,
    api_key: apiKey.trim() || undefined,
  })
  const endpointReady = isICloud || endpoint.trim() !== ""
  const ready = endpointReady && canSave(provider, draft, editing) && !props.pending
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!ready) return
    props.onSave({
      provider,
      name: name.trim() || providerName,
      endpoint: endpoint.trim(),
      credentials: credentials(),
      allow_private_network: allowPrivate,
      sync_interval_minutes: interval,
    })
  }
  const testConnection = async () => {
    if (!isWebDAV || !endpointReady || connection.status === "pending") return
    const generation = ++testGeneration.current
    setConnection({ status: "pending" })
    try {
      const result = await props.onTest({
        account_id: props.account?.id,
        provider,
        endpoint: endpoint.trim(),
        credentials: credentials(),
        allow_private_network: allowPrivate,
      })
      if (testGeneration.current !== generation) return
      setConnection({ status: "success", endpoint: result.endpoint })
    } catch (error) {
      if (testGeneration.current !== generation) return
      const message =
        error instanceof APIError && error.code === "authentication_error"
          ? t("webdavAuthenticationFailed")
          : error instanceof Error
            ? error.message
            : t("connectionTestFailed")
      setConnection({ status: "error", message })
    }
  }

  return (
    <Dialog.Root open={props.open} onOpenChange={props.onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog-content sync-account-dialog" aria-describedby={undefined}>
          <div className="dialog-header">
            <Dialog.Title>{editing ? t("editSyncAccount") : t("addSyncAccount")}</Dialog.Title>
            <Dialog.Close asChild>
              <button
                className="icon-button"
                type="button"
                aria-label={t("close")}
                title={t("close")}
              >
                <X />
              </button>
            </Dialog.Close>
          </div>
          <form className="dialog-form sync-dialog-form" onSubmit={submit}>
            <label className="field-label" htmlFor="sync-provider">
              {t("provider")}
            </label>
            <select
              id="sync-provider"
              className="select-input"
              value={provider}
              disabled={editing}
              onChange={(event) => changeProvider(event.target.value as SyncProviderID)}
            >
              {(["libraryCloudSync", "readingServiceSync"] as const).map((group) => (
                <optgroup label={t(group)} key={group}>
                  {props.providers
                    .filter((item) => providerGroup(item.id) === group)
                    .map((item) => (
                      <option value={item.id} key={item.id}>
                        {item.name}
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
            <ProviderNote provider={provider} onPreset={applyNutstore} />
            <label className="field-label" htmlFor="sync-name">
              {t("accountName")}
            </label>
            <input
              id="sync-name"
              className="text-input"
              value={name}
              placeholder={providerName}
              maxLength={120}
              onChange={(event) => setName(event.target.value)}
            />
            <EndpointField
              provider={provider}
              endpoint={endpoint}
              onChange={(value) => {
                setEndpoint(value)
                invalidateConnectionTest()
              }}
            />
            <CredentialFields
              provider={provider}
              editing={editing}
              credentials={draft}
              change={(field, value) => {
                setDraft((current) => ({ ...current, [field]: value }))
                invalidateConnectionTest()
              }}
            />
            {editing && !isICloud && <p className="field-hint">{t("savedCredentialsHint")}</p>}
            <label className="field-label" htmlFor="sync-interval">
              {t("syncInterval")}
            </label>
            <select
              id="sync-interval"
              className="select-input"
              value={interval}
              onChange={(event) => setInterval(Number(event.target.value))}
            >
              <option value={15}>{t("minutes15")}</option>
              <option value={30}>{t("minutes30")}</option>
              <option value={60}>{t("hour1")}</option>
              <option value={180}>{t("hours3")}</option>
              <option value={720}>{t("hours12")}</option>
              <option value={1440}>{t("day1")}</option>
            </select>
            {!isICloud && (
              <label className="checkbox-row" htmlFor="sync-private-network">
                <input
                  id="sync-private-network"
                  type="checkbox"
                  checked={allowPrivate}
                  onChange={(event) => {
                    setAllowPrivate(event.target.checked)
                    invalidateConnectionTest()
                  }}
                />
                <span>{t("allowPrivateEndpoint")}</span>
              </label>
            )}
            {connection.status === "success" && (
              <p className="form-status form-status--success" role="status">
                <CheckCircle />
                {t("connectionSuccessful")}
              </p>
            )}
            {connection.status === "error" && (
              <p className="form-error" role="alert">
                {connection.message}
              </p>
            )}
            {props.error && (
              <p className="form-error" role="alert">
                {props.error.message}
              </p>
            )}
            <div className="dialog-actions dialog-actions--split">
              {isWebDAV && (
                <button
                  className="button button--secondary"
                  type="button"
                  disabled={!endpointReady || connection.status === "pending"}
                  onClick={() => void testConnection()}
                >
                  {connection.status === "pending" ? (
                    <CircleNotch className="spin" />
                  ) : (
                    <PlugsConnected />
                  )}
                  {connection.status === "pending" ? t("testingConnection") : t("testConnection")}
                </button>
              )}
              <button className="button button--primary" type="submit" disabled={!ready}>
                {props.pending ? <CircleNotch className="spin" /> : <CloudArrowDown />}
                {editing ? t("saveChanges") : t("addAccount")}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

const nutstoreURL = "https://dav.jianguoyun.com/dav/ReFlow/"
function providerGroup(provider: SyncProviderID) {
  return provider === "webdav" || provider === "icloud" ? "libraryCloudSync" : "readingServiceSync"
}

function ProviderNote({ provider, onPreset }: { provider: SyncProviderID; onPreset: () => void }) {
  const { t } = useTranslation()
  if (providerGroup(provider) !== "libraryCloudSync") return null
  const isICloud = provider === "icloud"
  return (
    <div className="sync-provider-note">
      {isICloud ? <AppleLogo /> : <CloudArrowUp />}
      <span>
        <strong>{isICloud ? t("icloudDrive") : "WebDAV"}</strong>
        <small>{isICloud ? t("icloudSyncDescription") : t("webdavSyncDescription")}</small>
      </span>
      {!isICloud && (
        <button
          className="button button--secondary sync-provider-note__action"
          type="button"
          onClick={onPreset}
        >
          {t("useNutstore")}
        </button>
      )}
    </div>
  )
}

function EndpointField({
  provider,
  endpoint,
  onChange,
}: {
  provider: SyncProviderID
  endpoint: string
  onChange: (value: string) => void
}) {
  const { t } = useTranslation()
  const isICloud = provider === "icloud"
  const isWebDAV = provider === "webdav"
  return (
    <>
      <label className="field-label" htmlFor="sync-endpoint">
        {isICloud ? t("icloudPath") : isWebDAV ? t("snapshotFileURL") : t("serverURL")}
      </label>
      <input
        id="sync-endpoint"
        className="text-input"
        type={isICloud ? "text" : "url"}
        inputMode={isICloud ? undefined : "url"}
        autoComplete={isICloud ? "off" : "url"}
        placeholder={
          isICloud
            ? t("icloudPathPlaceholder")
            : isWebDAV
              ? nutstoreURL
              : "https://reader.example.com"
        }
        value={endpoint}
        onChange={(event) => onChange(event.target.value)}
      />
      {isICloud && <p className="field-hint">{t("icloudDefaultPathHint")}</p>}
      {isICloud && <p className="field-hint">{t("icloudOtherDevicesHint")}</p>}
      {isWebDAV && <p className="field-hint">{t("nutstoreWebDAVHint")}</p>}
    </>
  )
}
