import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Books, CircleNotch, DownloadSimple, UploadSimple } from "@phosphor-icons/react"
import { useRef } from "react"

import { useTranslation } from "../../lib/i18n"
import {
  APIError,
  downloadFile,
  MAX_BACKUP_BYTES,
  listPreferences,
  putPreference,
} from "../../api/client"
import { toast } from "../../store/toast"
import type { UseQueryResult } from "@tanstack/react-query"
import type { PreferencesDialogProps } from "../PreferencesDialog"

export function LibrarySettings(
  props: Pick<PreferencesDialogProps, "restorePending" | "onRestore" | "onOrganizeLibrary"> & {
    confirm: (message: string, action: () => void) => void
    preferencesQuery: UseQueryResult<Awaited<ReturnType<typeof listPreferences>>>
  },
) {
  const { t } = useTranslation()
  const { preferencesQuery } = props
  const queryClient = useQueryClient()
  const retentionMutation = useMutation({
    mutationFn: (days: number) => putPreference("retention_days", days),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["preferences"] }),
  })
  const retentionDays =
    typeof preferencesQuery.data?.items?.retention_days === "number"
      ? preferencesQuery.data.items.retention_days
      : 0
  const restoreInput = useRef<HTMLInputElement>(null)

  const selectBackup = (file?: File) => {
    if (restoreInput.current) restoreInput.current.value = ""
    if (!file) return
    if (file.size > MAX_BACKUP_BYTES) return toast(t("backupTooLarge"))
    props.confirm(t("restoreConfirmation"), () => props.onRestore(file))
  }
  return (
    <>
      <section className="preference-section preference-section--row">
        <div>
          <h2>{t("subscriptions")}</h2>
          <p>{t("subscriptionsDescription")}</p>
        </div>
        <div className="button-group">
          <button
            className="button button--secondary"
            type="button"
            onClick={props.onOrganizeLibrary}
          >
            <Books />
            {t("manage")}
          </button>
          <button
            className="button button--secondary"
            type="button"
            onClick={() => {
              void downloadFile("/api/v1/exports/opml", "reflow-subscriptions.opml").catch(() =>
                toast(t("downloadFailed")),
              )
            }}
          >
            <DownloadSimple />
            {t("export")}
          </button>
        </div>
      </section>
      <section className="preference-section preference-section--row">
        <div>
          <h2>{t("retentionTitle")}</h2>
          <p>{t("retentionDescription")}</p>
          {retentionMutation.isError && (
            <p className="form-error" role="alert">
              {t("retentionSaveFailed")}
            </p>
          )}
          {preferencesQuery.isError && (
            <p className="form-error" role="alert">
              {t("retentionLoadFailed")}
            </p>
          )}
        </div>
        {preferencesQuery.isError ? (
          <button
            type="button"
            disabled={preferencesQuery.isFetching}
            onClick={() => void preferencesQuery.refetch()}
          >
            {t("retry")}
          </button>
        ) : (
          <select
            className="select-input preference-language"
            aria-label={t("retentionTitle")}
            value={retentionMutation.isPending ? retentionMutation.variables : retentionDays}
            disabled={preferencesQuery.isPending || retentionMutation.isPending}
            onChange={(event) => retentionMutation.mutate(Number(event.target.value))}
          >
            <option value="0">{t("retentionForever")}</option>
            <option value="30">{t("retentionDays30")}</option>
            <option value="90">{t("retentionDays90")}</option>
            <option value="180">{t("retentionDays180")}</option>
            <option value="365">{t("retentionDays365")}</option>
          </select>
        )}
      </section>
      <section className="preference-section preference-section--row">
        <div>
          <h2>{t("libraryBackup")}</h2>
          <p>{t("backupDescription")}</p>
        </div>
        <div className="button-group">
          <button
            className="button button--secondary"
            type="button"
            onClick={() => {
              void downloadFile("/api/v1/backup", "reflow-backup.json").catch((error: unknown) =>
                toast(
                  t(
                    error instanceof APIError && error.status === 413
                      ? "backupExportTooLarge"
                      : "downloadFailed",
                  ),
                ),
              )
            }}
          >
            <DownloadSimple />
            {t("backup")}
          </button>
          <input
            ref={restoreInput}
            className="sr-only"
            type="file"
            accept="application/json,.json"
            onChange={(event) => selectBackup(event.target.files?.[0])}
          />
          <button
            className="button button--secondary"
            type="button"
            disabled={props.restorePending}
            onClick={() => restoreInput.current?.click()}
          >
            {props.restorePending ? <CircleNotch className="spin" /> : <UploadSimple />}
            {t("restore")}
          </button>
        </div>
      </section>
    </>
  )
}
