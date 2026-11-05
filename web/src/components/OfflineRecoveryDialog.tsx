import * as Dialog from "@radix-ui/react-dialog"
import { useEffect, useState } from "react"

import { useTranslation } from "../lib/i18n"
import {
  discardQuarantinedMutations,
  getKnownLibraryEpoch,
  listQuarantinedMutations,
  restoreQuarantinedMutations,
  subscribeOfflineChanges,
  type QuarantinedMutationRecord,
} from "../offline/database"
import { ConfirmDialog } from "./ConfirmDialog"

export function OfflineRecoveryDialog(props: { onRecovered: () => Promise<void> }) {
  const { t } = useTranslation()
  const [records, setRecords] = useState<QuarantinedMutationRecord[]>([])
  const [epoch, setEpoch] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState(false)
  const [confirmation, setConfirmation] = useState<{
    action: "restore" | "discard"; ids: string[]; epoch: string | null
  } | null>(null)
  useEffect(() => {
    let mounted = true
    let revision = 0
    const refresh = async () => {
      const current = ++revision
      try {
        const [saved, currentEpoch] = await Promise.all([listQuarantinedMutations(), getKnownLibraryEpoch()])
        if (!mounted || current !== revision) return
        setRecords(saved)
        setEpoch(currentEpoch)
      } catch {
        if (mounted) setError(true)
      }
    }
    const unsubscribe = subscribeOfflineChanges(() => { void refresh() })
    void refresh()
    return () => { mounted = false; unsubscribe() }
  }, [])
  const confirm = async () => {
    const choice = confirmation
    setConfirmation(null)
    if (!choice) return
    setPending(true)
    setError(false)
    try {
      if (choice.action === "discard") await discardQuarantinedMutations(choice.ids)
      else {
        if (!choice.epoch) throw new Error("Library generation unavailable")
        await restoreQuarantinedMutations(choice.ids, choice.epoch)
        await props.onRecovered()
      }
    } catch { setError(true) }
    finally { setPending(false) }
  }
  if (records.length === 0 && !error) return null
  return <>
    <aside role="status" className="offline-banner" style={{ top: "auto", bottom: "max(80px, env(safe-area-inset-bottom))", maxWidth: "calc(100vw - 2rem)", display: "flex", alignItems: "center", gap: "var(--space-3)" }}>
      <span>{t("offlineRecoveryTitle")}</span>
      <button className="button button--secondary" type="button" onClick={() => setOpen(true)}>
        {t("offlineRecoveryReview")} ({records.length})
      </button>
    </aside>
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog-content" aria-describedby="offline-recovery-description">
          <div className="dialog-header"><Dialog.Title>{t("offlineRecoveryTitle")}</Dialog.Title></div>
          <Dialog.Description id="offline-recovery-description">{t("offlineRecoveryDescription")}</Dialog.Description>
          <ul style={{ maxHeight: "45vh", overflowY: "auto" }}>
            {records.map((record) => <li key={record.mutationID}>
              <code>{record.entryID}</code> · {record.libraryEpoch ?? t("offlineRecoveryUnknownLibrary")}
              <ul>
                {record.patch.is_read !== undefined && <li>{t("offlineRecoveryRead")}: {String(record.patch.is_read)}</li>}
                {record.patch.is_starred !== undefined && <li>{t("offlineRecoveryStar")}: {String(record.patch.is_starred)}</li>}
                {record.patch.is_read_later !== undefined && <li>{t("offlineRecoveryLater")}: {String(record.patch.is_read_later)}</li>}
              </ul>
            </li>)}
          </ul>
          {error && <p role="alert">{t("offlineRecoveryFailed")}</p>}
          <div className="dialog-actions">
            <Dialog.Close asChild><button className="button button--secondary" type="button">{t("cancel")}</button></Dialog.Close>
            <button className="button button--danger" type="button" disabled={pending || !records.length}
              onClick={() => setConfirmation({ action: "discard", ids: records.map((record) => record.mutationID), epoch })}>
              {t("offlineRecoveryDiscard")}
            </button>
            <button className="button button--primary" type="button" disabled={pending || !epoch || !records.length}
              onClick={() => setConfirmation({ action: "restore", ids: records.map((record) => record.mutationID), epoch })}>
              {t("offlineRecoveryRestore")}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
    <ConfirmDialog open={confirmation !== null}
      message={t(confirmation?.action === "restore" ? "offlineRecoveryRestoreConfirm" : "offlineRecoveryDiscardConfirm")}
      onOpenChange={(next) => { if (!next) setConfirmation(null) }} onConfirm={() => { void confirm() }} />
  </>
}
