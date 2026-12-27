import * as Dialog from "@radix-ui/react-dialog"
import { QUICK_TASK_QUERY_KEY, TASK_QUERY_KEY } from "./workbench/taskQueryKeys"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Books, Brain, Cloud, Devices, ListChecks, Palette, Tag, X } from "@phosphor-icons/react"
import { useCallback, useRef, useState } from "react"

import type {
  AIProfile,
  AIUsage,
  Device,
  Folder,
  ServerStatus,
  Subscription,
  SyncAccount,
  SyncProviderID,
} from "../api/types"
import { useTranslation } from "../lib/i18n"
import { listPreferences, putPreference } from "../api/client"
import { ConfirmDialog } from "./ConfirmDialog"
import { type ThemeMode } from "../store/reader"

import { TagsSection } from "./preferences/TagsSection"
import { InterfaceSettings } from "./preferences/InterfaceSettings"
import { SyncSettings } from "./preferences/SyncSettings"
import { AISettings } from "./preferences/AISettings"
import { DeviceSettings } from "./preferences/DeviceSettings"
import { LibrarySettings } from "./preferences/LibrarySettings"

export interface PreferencesDialogProps {
  open: boolean
  activeTab: PreferenceTab
  theme: ThemeMode
  status?: ServerStatus
  restorePending: boolean
  error: Error | null
  devices: Device[]
  devicesLoading?: boolean
  onRetryDevices?: () => void
  revokingDeviceID?: string
  syncAccounts: SyncAccount[]
  syncLoading?: boolean
  onRetrySync?: () => void
  syncPendingID?: string
  aiProfiles: AIProfile[]
  aiUsage?: AIUsage
  folders: Folder[]
  subscriptions: Subscription[]
  pairingCode?: { code: string; expires_at: string }
  pairingCodePending: boolean
  onOpenChange: (open: boolean) => void
  onTabChange: (tab: PreferenceTab) => void
  onRestore: (file: File) => void
  onCreatePairingCode: () => void
  onRevokeDevice: (deviceID: string) => void
  onAddSyncAccount: (provider?: SyncProviderID) => void
  onEditSyncAccount: (account: SyncAccount) => void
  onToggleSyncAccount: (accountID: string, enabled: boolean) => void
  onRunSyncAccount: (accountID: string, mode: "auto" | "push" | "pull") => void
  onDeleteSyncAccount: (accountID: string) => void
  onOrganizeLibrary: () => void
  onAddAIProfile: () => void
  onEditAIProfile: (profile: AIProfile) => void
  onToggleAIProfile: (profileID: string, enabled: boolean) => void
  onDefaultAIProfile: (profileID: string) => void
  onDeleteAIProfile: (profileID: string) => void
}

export type PreferenceTab = "interface" | "tags" | "tasks" | "ai" | "sync" | "library" | "devices"

const taskArchiveOptions = [0, 7, 15, 30, 60, 90]

const tabs: Array<{
  id: PreferenceTab
  labelKey: string
  descriptionKey: string
  icon: typeof Brain
}> = [
  {
    id: "interface",
    labelKey: "interface",
    descriptionKey: "interfaceSettingsDescription",
    icon: Palette,
  },
  // 工作台标签排在界面之后、AI 之前：它是用户每天要进出调整的清单，而 interface 是
  // 默认档，紧随其后是最短路径；它管的也不是资料库那套 `Tag`（另一个端点、另一个
  // 实体），放进 library 反而会被当成订阅标签。
  {
    id: "tags",
    labelKey: "researchTags",
    descriptionKey: "tagsSettingsDescription",
    icon: Tag,
  },
  {
    id: "tasks",
    labelKey: "taskArchiveSettings",
    descriptionKey: "taskAutoArchiveHint",
    icon: ListChecks,
  },
  { id: "ai", labelKey: "aiAndLanguage", descriptionKey: "aiSettingsDescription", icon: Brain },
  { id: "sync", labelKey: "sync", descriptionKey: "syncSettingsDescription", icon: Cloud },
  { id: "library", labelKey: "library", descriptionKey: "librarySettingsDescription", icon: Books },
  {
    id: "devices",
    labelKey: "devices",
    descriptionKey: "deviceSettingsDescription",
    icon: Devices,
  },
]

export function PreferencesDialog(props: PreferencesDialogProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const preferencesQuery = useQuery({
    queryKey: ["preferences"],
    queryFn: ({ signal }) => listPreferences(signal),
    enabled: props.open,
  })
  const taskArchiveMutation = useMutation({
    mutationFn: (days: number) => putPreference("task_archive_days", days),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["preferences"] }),
        queryClient.invalidateQueries({ queryKey: QUICK_TASK_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: TASK_QUERY_KEY }),
      ])
    },
  })
  const taskArchiveDays =
    taskArchiveOptions.find((days) => days === preferencesQuery.data?.items?.task_archive_days) ??
    15
  const [conflict, setConflict] = useState("")
  const [autoTagSearch, setAutoTagSearch] = useState("")
  const [pendingConfirmation, setPendingConfirmation] = useState<{
    message: string
    action: () => void
  } | null>(null)
  // 标签改名格进入编辑时置真：Radix 的 Escape 监听挂在 document 的**捕获**阶段
  // （dismissable-layer 里 addEventListener(..., {capture:true})），事件还没走到
  // React 的合成处理器就已经判定要关对话框了，所以格子里 stopPropagation 拦不住，
  // 只能走 Content 自己的 onEscapeKeyDown 放行。
  const renameGuard = useRef(false)
  const setRenaming = useCallback((active: boolean) => {
    renameGuard.current = active
  }, [])
  const active = tabs.find((tab) => tab.id === props.activeTab) ?? tabs[0]!

  const confirm = (message: string, action: () => void) =>
    setPendingConfirmation({ message, action })
  return (
    <>
      <Dialog.Root open={props.open} onOpenChange={props.onOpenChange}>
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content
            className="dialog-content preferences-dialog"
            aria-describedby={undefined}
            onEscapeKeyDown={(event) => {
              if (renameGuard.current) event.preventDefault()
            }}
          >
            <div className="preferences-layout">
              <aside className="preferences-nav">
                <div className="preferences-nav__brand">
                  <img src="/icons/reflow-mark-192.png" alt="" draggable={false} />
                  <span>
                    <strong>ReFlow</strong>
                    <small>{t("preferencesTitle")}</small>
                  </span>
                </div>
                <nav aria-label={t("preferencesTitle")}>
                  {tabs.map((tab) => {
                    const Icon = tab.icon
                    return (
                      <button
                        className={
                          props.activeTab === tab.id
                            ? "preferences-nav__item preferences-nav__item--active"
                            : "preferences-nav__item"
                        }
                        type="button"
                        key={tab.id}
                        aria-current={props.activeTab === tab.id ? "page" : undefined}
                        onClick={() => props.onTabChange(tab.id)}
                      >
                        <Icon />
                        <span>{t(tab.labelKey)}</span>
                      </button>
                    )
                  })}
                </nav>
                <small>ReFlow {props.status?.version ?? ""}</small>
              </aside>

              <main className="preferences-main">
                <div className="dialog-header preferences-header">
                  <div>
                    <Dialog.Title>{t(active.labelKey)}</Dialog.Title>
                  </div>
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
                <div className="preferences-scroll" key={props.activeTab}>
                  <p className="preferences-intro">{t(active.descriptionKey)}</p>

                  {props.activeTab === "interface" && (
                    <InterfaceSettings
                      theme={props.theme}
                      conflict={conflict}
                      setConflict={setConflict}
                    />
                  )}
                  {props.activeTab === "tags" && (
                    <TagsSection t={t} onRenaming={setRenaming} onConfirm={confirm} />
                  )}
                  {props.activeTab === "tasks" && (
                    <section className="preference-section preference-section--row">
                      <div>
                        <h2>{t("taskAutoArchive")}</h2>
                        {taskArchiveMutation.isError && (
                          <p className="form-error" role="alert">
                            {t("taskArchiveSaveFailed")}
                          </p>
                        )}
                        {preferencesQuery.isError && (
                          <p className="form-error" role="alert">
                            {t("taskLoadFailed")}
                          </p>
                        )}
                      </div>
                      {preferencesQuery.isError ? (
                        <button type="button" onClick={() => void preferencesQuery.refetch()}>
                          {t("retry")}
                        </button>
                      ) : (
                        <select
                          className="select-input preference-language"
                          aria-label={t("taskAutoArchive")}
                          value={
                            taskArchiveMutation.isPending
                              ? taskArchiveMutation.variables
                              : taskArchiveDays
                          }
                          disabled={preferencesQuery.isPending || taskArchiveMutation.isPending}
                          onChange={(event) =>
                            taskArchiveMutation.mutate(Number(event.target.value))
                          }
                        >
                          {taskArchiveOptions.map((days) => (
                            <option key={days} value={days}>
                              {days === 0
                                ? t("taskArchiveOff")
                                : t("taskArchiveDays").replace("{days}", String(days))}
                            </option>
                          ))}
                        </select>
                      )}
                    </section>
                  )}

                  {props.activeTab === "ai" && (
                    <AISettings
                      {...props}
                      autoTagSearch={autoTagSearch}
                      setAutoTagSearch={setAutoTagSearch}
                    />
                  )}
                  {props.activeTab === "sync" && <SyncSettings {...props} confirm={confirm} />}
                  {props.activeTab === "library" && (
                    <LibrarySettings
                      {...props}
                      preferencesQuery={preferencesQuery}
                      confirm={confirm}
                    />
                  )}
                  {props.activeTab === "devices" && <DeviceSettings {...props} confirm={confirm} />}
                </div>
                {props.error && (
                  <p className="form-error preferences-error" role="alert">
                    {props.error.message}
                  </p>
                )}
                <footer className="dialog-meta">API {props.status?.api_version ?? "v1"}</footer>
              </main>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <ConfirmDialog
        open={pendingConfirmation !== null}
        message={pendingConfirmation?.message ?? ""}
        onOpenChange={(open) => {
          if (!open) setPendingConfirmation(null)
        }}
        onConfirm={() => {
          const action = pendingConfirmation?.action
          setPendingConfirmation(null)
          action?.()
        }}
      />
    </>
  )
}
