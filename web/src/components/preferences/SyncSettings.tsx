import { DifferencePreview } from "../workbench/DifferencePreview"
import {
  ArrowsClockwise,
  AppleLogo,
  CircleNotch,
  Cloud,
  CloudArrowDown,
  CloudArrowUp,
  CaretRight,
  PencilSimple,
  Plus,
  Trash,
} from "@phosphor-icons/react"

import type { SyncAccount, SyncProviderID } from "../../api/types"
import { useTranslation, type Locale, type Translator } from "../../lib/i18n"
import type { PreferencesDialogProps } from "../PreferencesDialog"

type SyncProps = Pick<
  PreferencesDialogProps,
  | "syncAccounts"
  | "syncLoading"
  | "syncPendingID"
  | "onRetrySync"
  | "onAddSyncAccount"
  | "onToggleSyncAccount"
  | "onRunSyncAccount"
  | "onEditSyncAccount"
  | "onDeleteSyncAccount"
> & { confirm: (message: string, action: () => void) => void }

export function SyncSettings(props: SyncProps) {
  const { t, locale } = useTranslation()
  const serviceAccounts = props.syncAccounts.filter(
    (account) => account.provider !== "webdav" && account.provider !== "icloud",
  )
  const cloudAccounts = props.syncAccounts.filter(
    (account) => account.provider === "webdav" || account.provider === "icloud",
  )

  const runCloudSync = (account: SyncAccount, mode: "auto" | "push" | "pull") => {
    const run = () => props.onRunSyncAccount(account.id, mode)
    if (mode === "auto") run()
    else props.confirm(t(mode === "push" ? "cloudPushConfirmation" : "cloudPullConfirmation"), run)
  }
  if (props.onRetrySync)
    return (
      <div role="alert" className="form-error">
        {t("syncLoadFailed")}{" "}
        <button type="button" onClick={props.onRetrySync}>
          {t("retry")}
        </button>
      </div>
    )
  if (props.syncLoading) return <p className="preference-empty">{t("loading")}</p>
  return (
    <>
      <CloudProviderGrid accounts={cloudAccounts} t={t} onSelect={props.onAddSyncAccount} />
      <SyncAccountSection
        title={t("libraryCloudSync")}
        description={t("libraryCloudSyncDescription")}
        empty={t("noCloudSyncAccounts")}
        accounts={cloudAccounts}
        locale={locale}
        t={t}
        pendingID={props.syncPendingID}
        onAdd={() => props.onAddSyncAccount()}
        onToggle={props.onToggleSyncAccount}
        onRun={runCloudSync}
        onEdit={props.onEditSyncAccount}
        onDelete={props.onDeleteSyncAccount}
        cloud
      />
      <SyncAccountSection
        title={t("readingServiceSync")}
        description={t("readingServiceSyncDescription")}
        empty={t("noServiceSyncAccounts")}
        accounts={serviceAccounts}
        locale={locale}
        t={t}
        pendingID={props.syncPendingID}
        onAdd={() => props.onAddSyncAccount("freshrss")}
        onToggle={props.onToggleSyncAccount}
        onRun={(account) => props.onRunSyncAccount(account.id, "auto")}
        onEdit={props.onEditSyncAccount}
        onDelete={props.onDeleteSyncAccount}
      />
    </>
  )
}
function SyncAccountSection(props: {
  title: string
  description: string
  empty: string
  accounts: SyncAccount[]
  locale: Locale
  t: Translator
  pendingID?: string
  cloud?: boolean
  onAdd: () => void
  onToggle: (accountID: string, enabled: boolean) => void
  onRun: (account: SyncAccount, mode: "auto" | "push" | "pull") => void
  onEdit: (account: SyncAccount) => void
  onDelete: (accountID: string) => void
}) {
  return (
    <section className="preference-section preference-section--flush">
      <div className="preference-heading preference-heading--intro">
        <div>
          <h2>{props.title}</h2>
          <p>{props.description}</p>
        </div>
        <button className="button button--secondary" type="button" onClick={props.onAdd}>
          <Plus />
          {props.t("add")}
        </button>
      </div>
      <div className="sync-account-list">
        {props.accounts.map((account) => {
          const pending = props.pendingID === account.id
          const conflict = account.last_error_code === "conflict"
          return (
            <div
              className={
                conflict ? "sync-account-row sync-account-row--conflict" : "sync-account-row"
              }
              key={account.id}
            >
              <label
                className="sync-account-toggle"
                title={account.enabled ? props.t("disableAccount") : props.t("enableAccount")}
              >
                <input
                  type="checkbox"
                  checked={account.enabled}
                  onChange={(event) => props.onToggle(account.id, event.target.checked)}
                />
                <span className="sr-only">
                  {props.t("enable")} {account.name}
                </span>
              </label>
              <span className="sync-account-copy">
                <strong>
                  {props.cloud && <Cloud />}
                  {account.name}
                </strong>
                <small className={account.last_error_message ? "sync-account-error" : undefined}>
                  {conflict
                    ? props.t("cloudConflict")
                    : (account.last_error_message ??
                      (account.last_sync_at
                        ? `${props.t("synced")} ${new Intl.DateTimeFormat(props.locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(account.last_sync_at))}`
                        : props.t("notSyncedYet")))}
                </small>
                {conflict && props.cloud && <DifferencePreview id={account.id} />}
              </span>
              <span className="sync-account-actions">
                <button
                  className="icon-button"
                  type="button"
                  aria-label={`${props.t("edit")} ${account.name}`}
                  title={props.t("editSyncAccount")}
                  onClick={() => props.onEdit(account)}
                >
                  <PencilSimple />
                </button>
                <button
                  className="icon-button"
                  type="button"
                  aria-label={`${props.t("syncNow")} ${account.name}`}
                  title={props.t("syncNow")}
                  disabled={!account.enabled || pending}
                  onClick={() => props.onRun(account, "auto")}
                >
                  {pending ? <CircleNotch className="spin" /> : <ArrowsClockwise />}
                </button>
                {props.cloud && (
                  <button
                    className="icon-button"
                    type="button"
                    aria-label={`${props.t("uploadLocalLibrary")} ${account.name}`}
                    title={props.t("uploadLocalLibrary")}
                    disabled={!account.enabled || pending}
                    onClick={() => props.onRun(account, "push")}
                  >
                    <CloudArrowUp />
                  </button>
                )}
                {props.cloud && (
                  <button
                    className="icon-button"
                    type="button"
                    aria-label={`${props.t("restoreFromCloud")} ${account.name}`}
                    title={props.t("restoreFromCloud")}
                    disabled={!account.enabled || pending}
                    onClick={() => props.onRun(account, "pull")}
                  >
                    <CloudArrowDown />
                  </button>
                )}
                <button
                  className="icon-button"
                  type="button"
                  aria-label={`${props.t("delete")} ${account.name}`}
                  title={props.t("deleteSyncAccount")}
                  onClick={() => props.onDelete(account.id)}
                >
                  <Trash />
                </button>
              </span>
            </div>
          )
        })}
        {props.accounts.length === 0 && <p className="preference-empty">{props.empty}</p>}
      </div>
    </section>
  )
}

function CloudProviderGrid(props: {
  accounts: SyncAccount[]
  t: Translator
  onSelect: (provider: SyncProviderID) => void
}) {
  const providers: Array<{
    id: "webdav" | "icloud"
    name: string
    description: string
    icon: typeof CloudArrowUp
  }> = [
    {
      id: "webdav",
      name: "WebDAV",
      description: props.t("webdavSyncDescription"),
      icon: CloudArrowUp,
    },
    {
      id: "icloud",
      name: props.t("icloudDrive"),
      description: props.t("icloudSyncDescription"),
      icon: AppleLogo,
    },
  ]

  return (
    <section className="preference-section preference-section--flush sync-provider-section">
      <div className="sync-provider-grid">
        {providers.map((provider) => {
          const accounts = props.accounts.filter((account) => account.provider === provider.id)
          const connected = accounts.some((account) => account.enabled)
          const Icon = provider.icon
          return (
            <button
              className={`sync-provider-card sync-provider-card--${provider.id}`}
              type="button"
              key={provider.id}
              onClick={() => props.onSelect(provider.id)}
            >
              <span className="sync-provider-card__icon">
                <Icon />
              </span>
              <span className="sync-provider-card__copy">
                <strong>{provider.name}</strong>
                <small>{provider.description}</small>
                <span>{connected ? props.t("connected") : props.t("notConfigured")}</span>
              </span>
              <CaretRight />
            </button>
          )
        })}
      </div>
    </section>
  )
}
