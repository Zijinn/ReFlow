import * as DropdownMenu from "@radix-ui/react-dropdown-menu"
import { useMutation, useQuery } from "@tanstack/react-query"
import {
  ArrowsClockwise,
  BellSimple,
  CaretDown,
  CloudArrowDown,
  CloudArrowUp,
  GearSix,
} from "@phosphor-icons/react"
import { useState } from "react"

import {
  APIError,
  getDidaSyncStatus,
  getRemindersSyncStatus,
  pullTasksFromDida,
  pushTasksToDida,
  syncTasksWithReminders,
} from "../../api/client"
import type { RemindersSyncDirection, RemindersSyncResult } from "../../api/types"
import { openAutomationSettings } from "../../lib/desktop"
import { useTranslation } from "../../lib/i18n"
import { toast } from "../../store/toast"
import { ConfirmDialog } from "../ConfirmDialog"

function changeCount(result: RemindersSyncResult) {
  return (
    result.created_in_reminders +
    result.created_in_reflow +
    result.updated_in_reminders +
    result.updated_in_reflow
  )
}

export function QuickTaskSync({ online, invalidate }: { online: boolean; invalidate: () => void }) {
  const { t } = useTranslation()
  const [remindersBusy, setRemindersBusy] = useState(false)
  const [remindersPreview, setRemindersPreview] = useState<{
    direction: RemindersSyncDirection
    result: RemindersSyncResult
  } | null>(null)
  const didaStatus = useQuery({
    queryKey: ["dida-sync-status"],
    queryFn: getDidaSyncStatus,
    staleTime: 60_000,
  })
  const remindersStatus = useQuery({
    queryKey: ["reminders-sync-status"],
    queryFn: getRemindersSyncStatus,
    staleTime: 60_000,
  })

  const didaMutation = useMutation({
    mutationFn: (direction: "push" | "pull") =>
      direction === "push" ? pushTasksToDida() : pullTasksFromDida(),
    onSuccess: (result, direction) => {
      invalidate()
      const count =
        direction === "push"
          ? result.created_in_dida + result.updated_in_dida
          : result.created_in_reflow + result.updated_in_reflow
      toast(
        t(direction === "push" ? "taskDidaPushDone" : "taskDidaPullDone").replace(
          "{count}",
          String(count),
        ),
      )
    },
    onError: (error) => {
      if (error instanceof APIError && error.code === "dida_sync_busy") toast(t("taskDidaBusy"))
      else if (error instanceof APIError && error.status === 503) toast(t("taskDidaUnavailable"))
      else toast(t("taskDidaFailed"))
    },
  })

  const remindersError = (error: unknown) => {
    if (error instanceof APIError) {
      if (error.code === "reminders_permission_denied") toast(t("taskRemindersPermission"))
      else if (error.code === "reminders_sync_busy") toast(t("taskRemindersBusy"))
      else if (error.code === "reminders_unavailable") toast(t("taskRemindersUnavailable"))
      else toast(t("taskRemindersFailed"))
      return
    }
    toast(t("taskRemindersFailed"))
  }

  const remindersSummary = (result: RemindersSyncResult) => {
    const count = changeCount(result)
    const conflicts = result.conflicts?.length ?? 0
    return (
      t("taskRemindersDone").replace("{count}", String(count)) +
      (conflicts > 0 ? t("taskRemindersConflictSuffix").replace("{count}", String(conflicts)) : "")
    )
  }

  const executeRemindersSync = async (
    direction: RemindersSyncDirection,
    dryRun: boolean,
  ): Promise<void> => {
    if (remindersBusy) return
    setRemindersBusy(true)
    try {
      let result = await syncTasksWithReminders(direction, dryRun)
      if (dryRun) {
        const total = changeCount(result)
        if (total > 0) {
          setRemindersPreview({ direction, result })
          return
        }
        result = await syncTasksWithReminders(direction, false)
      }
      invalidate()
      void remindersStatus.refetch()
      toast(remindersSummary(result))
      const dueKept = result.skipped?.length ?? 0
      if (dueKept > 0) {
        toast(t("taskRemindersDueKept").replace("{count}", String(dueKept)))
      }
    } catch (error) {
      remindersError(error)
    } finally {
      setRemindersBusy(false)
    }
  }

  const requestRemindersSync = (direction: RemindersSyncDirection) => {
    if (remindersBusy) return
    const status = remindersStatus.data
    if (!status?.available) {
      toast(
        status?.permission_required ? t("taskRemindersPermission") : t("taskRemindersUnavailable"),
      )
      return
    }
    if (direction === "merge" && !status.last_sync) {
      void executeRemindersSync(direction, true)
      return
    }
    void executeRemindersSync(direction, false)
  }

  const remindersVisible = Boolean(
    remindersStatus.data?.available || remindersStatus.data?.permission_required,
  )
  const remindersState = remindersStatus.data?.permission_required
    ? "warning"
    : remindersStatus.data?.available
      ? remindersStatus.data.last_sync
        ? "ok"
        : "idle"
      : "off"
  const remindersTitle = remindersStatus.data?.available
    ? `${t("taskRemindersSync")} · ${remindersStatus.data.list_name}`
    : (remindersStatus.data?.reason ?? t("taskRemindersUnavailable"))

  const syncDida = (direction: "push" | "pull") => {
    if (!online || !didaStatus.data?.available || didaMutation.isPending) return
    didaMutation.mutate(direction)
  }

  return (
    <>
      <div className="wb-tm-dida-actions">
        <button
          type="button"
          className="wb-btn"
          disabled={!online || !didaStatus.data?.available || didaMutation.isPending}
          title={
            didaStatus.data?.available
              ? `${t("taskDidaPush")} · ${didaStatus.data.project}`
              : t("taskDidaUnavailable")
          }
          onClick={() => syncDida("push")}
        >
          <CloudArrowUp size={14} weight="bold" aria-hidden="true" />
          {t("taskDidaPush")}
        </button>
        <button
          type="button"
          className="wb-btn"
          disabled={!online || !didaStatus.data?.available || didaMutation.isPending}
          title={
            didaStatus.data?.available
              ? `${t("taskDidaPull")} · ${didaStatus.data.project}`
              : t("taskDidaUnavailable")
          }
          onClick={() => syncDida("pull")}
        >
          <CloudArrowDown size={14} weight="bold" aria-hidden="true" />
          {t("taskDidaPull")}
        </button>
      </div>
      {remindersVisible && (
        <div className="wb-tm-reminders" data-state={remindersState}>
          <button
            type="button"
            className="wb-btn wb-tm-reminders-main"
            disabled={remindersBusy || !remindersStatus.data?.available}
            title={remindersTitle}
            onClick={() => requestRemindersSync("merge")}
          >
            <span className="wb-tm-reminders-dot" data-state={remindersState} aria-hidden="true" />
            <BellSimple size={14} aria-hidden="true" />
            {t("taskRemindersSync")}
          </button>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button
                type="button"
                className="wb-btn wb-tm-reminders-more"
                aria-label={t("taskRemindersMore")}
                title={t("taskRemindersMore")}
                disabled={remindersBusy}
              >
                <CaretDown size={12} weight="bold" aria-hidden="true" />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="wb-tm-reminders-menu" align="end" sideOffset={6}>
                {remindersStatus.data?.available ? (
                  <>
                    <DropdownMenu.Item
                      className="wb-tm-reminders-item"
                      onSelect={() => requestRemindersSync("merge")}
                    >
                      <ArrowsClockwise size={14} aria-hidden="true" />
                      {t("taskRemindersSyncNow")}
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      className="wb-tm-reminders-item"
                      onSelect={() => requestRemindersSync("push")}
                    >
                      <CloudArrowUp size={14} aria-hidden="true" />
                      {t("taskRemindersPush")}
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      className="wb-tm-reminders-item"
                      onSelect={() => requestRemindersSync("pull")}
                    >
                      <CloudArrowDown size={14} aria-hidden="true" />
                      {t("taskRemindersPull")}
                    </DropdownMenu.Item>
                    <DropdownMenu.Separator className="wb-tm-reminders-separator" />
                    <DropdownMenu.Item
                      className="wb-tm-reminders-item wb-tm-reminders-status"
                      disabled
                    >
                      {t("taskRemindersLastSync")}:{" "}
                      {remindersStatus.data.last_sync
                        ? new Date(remindersStatus.data.last_sync).toLocaleString()
                        : t("taskRemindersNeverSynced")}
                    </DropdownMenu.Item>
                  </>
                ) : (
                  <DropdownMenu.Item
                    className="wb-tm-reminders-item wb-tm-reminders-status"
                    disabled
                  >
                    {remindersTitle}
                  </DropdownMenu.Item>
                )}
                {remindersStatus.data?.permission_required && (
                  <DropdownMenu.Item
                    className="wb-tm-reminders-item"
                    onSelect={() => void openAutomationSettings()}
                  >
                    <GearSix size={14} aria-hidden="true" />
                    {t("taskRemindersOpenSettings")}
                  </DropdownMenu.Item>
                )}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </div>
      )}
      <ConfirmDialog
        open={remindersPreview !== null}
        message={
          remindersPreview
            ? t("taskRemindersPreview")
                .replace(
                  "{push}",
                  String(
                    remindersPreview.result.created_in_reminders +
                      remindersPreview.result.updated_in_reminders,
                  ),
                )
                .replace("{pull}", String(remindersPreview.result.created_in_reflow))
                .replace("{update}", String(remindersPreview.result.updated_in_reflow))
            : ""
        }
        onOpenChange={(openState) => {
          if (!openState) setRemindersPreview(null)
        }}
        onConfirm={() => {
          const direction = remindersPreview?.direction ?? "merge"
          setRemindersPreview(null)
          void executeRemindersSync(direction, false)
        }}
      />
    </>
  )
}
