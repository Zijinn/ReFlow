import { ArrowsClockwise, CheckCircle, Pulse, WarningCircle, X } from "@phosphor-icons/react"
import * as Dialog from "@radix-ui/react-dialog"
import { useQueryClient } from "@tanstack/react-query"
import { useMemo, useState } from "react"

import { APIError, refreshFeed, updateFeed } from "../api/client"
import type { Subscription } from "../api/types"
import { sourceDate } from "../lib/readerDates"
import type { LibraryIndex } from "../lib/folders"
import { needsAttention, primaryStatus, providerLabel } from "../lib/feedHealth"
import { useTranslation } from "../lib/i18n"
import { getGeneration } from "../offline/database"

export function HealthButton({
  subscriptions,
  onClick,
}: {
  subscriptions: Subscription[]
  onClick: () => void
}) {
  const { t } = useTranslation()
  const count = useMemo(() => subscriptions.filter(needsAttention).length, [subscriptions])
  const label = t("subscriptionHealth") + (count ? " · " + count : "")
  return (
    <button
      type="button"
      className="health-trigger"
      data-alert={count > 0}
      title={label}
      aria-label={label}
      onClick={onClick}
    >
      <Pulse aria-hidden="true" />
      {count > 0 && <span>{count}</span>}
    </button>
  )
}

export function SubscriptionHealth({
  index,
  focusID,
  onClose,
  onSelect,
}: {
  index: LibraryIndex
  focusID?: string
  onClose: () => void
  onSelect: (source: Subscription) => void
}) {
  const { t, locale } = useTranslation()
  const client = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState("")
  const { visible, available } = useMemo(() => {
    const visible = index.subscriptions
      .filter((s) => needsAttention(s) || s.supplement?.enabled)
      .sort(
        (a, b) =>
          Number(b.feed_id === focusID) - Number(a.feed_id === focusID) ||
          Number(Boolean(b.supplement)) - Number(Boolean(a.supplement)) ||
          b.failure_count - a.failure_count ||
          a.title.localeCompare(b.title, locale),
      )
    const available = visible.filter(
      (s) => s.supplement && !s.supplement.enabled && !s.supplement.existing_feed_id,
    )
    return { visible, available }
  }, [index, focusID, locale])

  async function change(items: Subscription[], enabled: boolean) {
    if (busy) return
    setBusy(true)
    const generation = getGeneration()
    let failed = 0
    let completed = 0
    try {
      for (const source of items) {
        if (generation !== getGeneration()) break
        setFeedback(t("healthSaving") + " " + (completed + failed + 1) + " / " + items.length)
        try {
          await updateFeed(source.feed_id, { supplement_enabled: enabled })
          if (enabled && generation === getGeneration()) {
            try {
              await refreshFeed(source.feed_id)
            } catch (error) {
              if (!(error instanceof APIError && error.code === "refresh_pending")) throw error
            }
          }
          completed++
        } catch {
          failed++
        }
      }
      await client.invalidateQueries({ queryKey: ["subscriptions"] })
      setFeedback(
        generation !== getGeneration()
          ? t("healthChanged")
          : (enabled ? t("healthQueued") : t("healthDisabled")).replace(
              "{count}",
              String(completed),
            ) + (failed ? " · " + t("healthFailures").replace("{count}", String(failed)) : ""),
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog-content journal-health">
          <div className="dialog-header">
            <Dialog.Title>{t("subscriptionHealth")}</Dialog.Title>
            <Dialog.Close className="icon-button" disabled={busy} aria-label={t("close")}>
              <X />
            </Dialog.Close>
          </div>
          <Dialog.Description>{t("healthHelp")}</Dialog.Description>
          {available.length > 0 && (
            <div className="journal-health__action">
              <span>{t("supplementHelp")}</span>
              <button
                className="button button--primary"
                type="button"
                disabled={busy}
                onClick={() => void change(available, true)}
              >
                {t("enableAvailable").replace("{count}", String(available.length))}
              </button>
            </div>
          )}
          {feedback && (
            <p role="status" className="journal-health__feedback">
              {feedback}
            </p>
          )}
          <ul className="journal-health__list">
            {visible.map((source) => {
              const supplement = source.supplement
              const existing =
                supplement?.existing_feed_id && index.byFeed.get(supplement.existing_feed_id)
              const filled =
                supplement?.active && !supplement.last_error && supplement.last_success_at
              return (
                <li key={source.id}>
                  {filled || !needsAttention(source) ? (
                    <CheckCircle className="is-covered" />
                  ) : (
                    <WarningCircle />
                  )}
                  <div>
                    <button
                      type="button"
                      className="journal-health__name"
                      disabled={busy}
                      onClick={() => onSelect(source)}
                    >
                      {source.title}
                    </button>
                    <p>
                      {t("primaryFeed")} {primaryStatus(source, t)}
                      {source.failure_count > 0 && " × " + source.failure_count}
                      {" · "}
                      {t("primaryLatest")}{" "}
                      {sourceDate(
                        source.primary_published_at ?? source.latest_published_at,
                        locale,
                      )}
                    </p>
                    <p>
                      {t("lastSuccessfulCheck")} {sourceDate(source.last_success_at, locale, true)}
                      {source.primary_published_at &&
                        source.latest_published_at !== source.primary_published_at &&
                        " · " +
                          t("latestEntry") +
                          " " +
                          sourceDate(source.latest_published_at, locale)}
                    </p>
                    {supplement && (
                      <p className="journal-health__provider">
                        {providerLabel(supplement.provider, t)} ·{" "}
                        {existing
                          ? t("alreadySubscribed")
                          : !supplement.enabled
                            ? t("supplementAvailable")
                            : supplement.last_error
                              ? t("supplementError") + " " + supplement.last_error
                              : filled
                                ? t("supplementChecked") +
                                  " " +
                                  sourceDate(supplement.last_success_at, locale, true)
                                : t("supplementStandby")}
                      </p>
                    )}
                  </div>
                  {existing && !supplement?.enabled ? (
                    <button
                      className="button button--secondary"
                      type="button"
                      disabled={busy}
                      onClick={() => onSelect(existing)}
                    >
                      {t("openExistingSource")}
                    </button>
                  ) : supplement ? (
                    <button
                      type="button"
                      className="button button--secondary"
                      disabled={busy}
                      aria-label={
                        (supplement.enabled ? t("disableSupplement") : t("enableSupplement")) +
                        " · " +
                        source.title
                      }
                      onClick={() => void change([source], !supplement.enabled)}
                    >
                      {!supplement.enabled && <ArrowsClockwise />}
                      {supplement.enabled ? t("disableSupplement") : t("enableSupplement")}
                    </button>
                  ) : (
                    <span>{t("noSupplement")}</span>
                  )}
                </li>
              )
            })}
          </ul>
          {visible.length === 0 && <p>{t("noFeedWarnings")}</p>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
