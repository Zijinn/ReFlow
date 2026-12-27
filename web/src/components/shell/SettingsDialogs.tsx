import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { lazy, Suspense, useMemo, type Dispatch, type SetStateAction } from "react"

import {
  createAIProfile,
  createRule,
  createSavedFilter,
  createTag,
  createPairingCode,
  createSyncAccount,
  deleteAIProfile,
  deleteRule,
  deleteSavedFilter,
  deleteTag,
  deleteSyncAccount,
  getAIUsage,
  listDevices,
  listRules,
  listAIProviders,
  listSyncAccounts,
  listSyncProviders,
  restoreBackup,
  revokeDevice,
  runSyncAccount,
  updateAIProfile,
  updateSyncAccount,
  testSyncConnection,
} from "../../api/client"
import type {
  AIProfile,
  AIProvider,
  SavedFilter,
  Tag,
  Folder,
  ServerStatus,
  Subscription,
  SyncAccount,
  SyncProvider,
  SyncProviderID,
} from "../../api/types"
import { useTranslation } from "../../lib/i18n"
import { toast } from "../../store/toast"
import type { EditAIProfileInput } from "../AIProfileDialog"
import type { PreferenceTab } from "../PreferencesDialog"
import type { ThemeMode } from "../../store/reader"
import type { useSubscriptions } from "./useSubscriptions"

const AIProfileDialog = lazy(() =>
  import("../AIProfileDialog").then((module) => ({ default: module.AIProfileDialog })),
)
const PreferencesDialog = lazy(() =>
  import("../PreferencesDialog").then((module) => ({ default: module.PreferencesDialog })),
)
const SyncAccountDialog = lazy(() =>
  import("../SyncAccountDialog").then((module) => ({ default: module.SyncAccountDialog })),
)
const LibraryOrganizationDialog = lazy(() =>
  import("../LibraryOrganizationDialog").then((module) => ({
    default: module.LibraryOrganizationDialog,
  })),
)
const BUILT_IN_CLOUD_PROVIDERS: SyncProvider[] = [
  { id: "webdav", name: "WebDAV" },
  { id: "icloud", name: "iCloud Drive" },
]

// At most one settings surface is visible. Its return tab belongs to the
// current editor and cannot leak into the next visit.
export type SettingsPage =
  | { kind: "preferences"; tab: PreferenceTab }
  | { kind: "sync"; provider?: SyncProviderID; account?: SyncAccount; returnTab: PreferenceTab }
  | { kind: "ai"; profile?: AIProfile; returnTab?: PreferenceTab }
  | { kind: "organize"; mode: "all" | "folders"; returnTab?: PreferenceTab }

type FolderActions = Pick<
  ReturnType<typeof useSubscriptions>,
  "createFolderMutation" | "deleteFolderMutation"
>
interface SettingsProps extends FolderActions {
  page: SettingsPage
  show: Dispatch<SetStateAction<SettingsPage | null>>
  theme: ThemeMode
  status?: ServerStatus
  folders: Folder[]
  subscriptions: Subscription[]
  tags: Tag[]
  savedFilters: SavedFilter[]
  aiProfiles: AIProfile[]
  recoverLibrary: () => Promise<void>
  requestConfirmation: (message: string, action: () => void) => void
}

export function SettingsDialogs(props: SettingsProps) {
  const { page, show } = props
  const close = () => {
    const tab = page.kind === "preferences" ? undefined : page.returnTab
    // An async save from a dismissed editor must not close the next dialog.
    show((current) => (current !== page ? current : tab ? { kind: "preferences", tab } : null))
  }

  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const tab = page.kind === "preferences" ? page.tab : null
  const syncProviders = useQuery({
    queryKey: ["sync-providers"],
    queryFn: ({ signal }) => listSyncProviders(signal),
    enabled: page.kind === "sync" || tab === "sync",
  })
  const aiProviders = useQuery({
    queryKey: ["ai-providers"],
    queryFn: ({ signal }) => listAIProviders(signal),
    enabled: page.kind === "ai" || tab === "ai",
  })
  const availableSyncProviders = useMemo(() => {
    const providers = new Map<SyncProviderID, SyncProvider>()
    for (const provider of BUILT_IN_CLOUD_PROVIDERS) providers.set(provider.id, provider)
    for (const provider of syncProviders.data?.items ?? []) providers.set(provider.id, provider)
    return Array.from(providers.values())
  }, [syncProviders.data?.items])

  const restore = useMutation({
    mutationFn: restoreBackup,
    onSuccess: async () => {
      await props.recoverLibrary()
      show(null)
    },
  })
  const pairingCodeMutation = useMutation({
    mutationFn: createPairingCode,
    onError: () => toast(t("pairCodeFailed")),
  })
  const revokeDeviceMutation = useMutation({
    mutationFn: revokeDevice,
    onError: () => toast(t("revokeFailed")),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["devices"] }),
  })
  const toggleSyncMutation = useMutation({
    mutationFn: ({ accountID, enabled }: { accountID: string; enabled: boolean }) =>
      updateSyncAccount(accountID, { enabled }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["sync-accounts"] }),
  })
  const runSyncMutation = useMutation({
    mutationFn: ({ accountID, mode }: { accountID: string; mode: "auto" | "push" | "pull" }) =>
      runSyncAccount(accountID, mode),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["sync-accounts"] }),
    onError: () => toast(t("syncRunFailed")),
  })
  const deleteSyncMutation = useMutation({
    mutationFn: deleteSyncAccount,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["sync-accounts"] }),
  })
  const toggleAIProfileMutation = useMutation({
    mutationFn: ({ profileID, enabled }: { profileID: string; enabled: boolean }) =>
      updateAIProfile(profileID, { enabled }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["ai-profiles"] }),
  })
  const defaultAIProfileMutation = useMutation({
    mutationFn: (profileID: string) => updateAIProfile(profileID, { is_default: true }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["ai-profiles"] }),
  })
  const deleteAIProfileMutation = useMutation({
    mutationFn: deleteAIProfile,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["ai-profiles"] }),
  })

  const devices = useQuery({
    queryKey: ["devices"],
    queryFn: ({ signal }) => listDevices(signal),
    enabled: tab === "devices",
  })
  const syncAccounts = useQuery({
    queryKey: ["sync-accounts"],
    queryFn: ({ signal }) => listSyncAccounts(signal),
    enabled: tab === "sync",
    refetchInterval: 30_000,
  })
  const aiUsage = useQuery({
    queryKey: ["ai-usage"],
    queryFn: ({ signal }) => getAIUsage(signal),
    enabled: tab === "ai",
  })
  const syncErrors = [toggleSyncMutation, runSyncMutation, deleteSyncMutation]
  const aiErrors = [toggleAIProfileMutation, defaultAIProfileMutation, deleteAIProfileMutation]
  const errors =
    tab === "sync" ? syncErrors : tab === "ai" ? aiErrors : tab === "library" ? [restore] : []
  const changeTab = (next: PreferenceTab) => show({ kind: "preferences", tab: next })
  const { requestConfirmation } = props
  if (page.kind === "organize")
    return <OrganizeLibrary {...props} mode={page.mode} onClose={close} />
  if (page.kind === "sync")
    return (
      <SyncEditor
        key={page.account?.id ?? "new"}
        account={page.account}
        provider={page.provider}
        providers={availableSyncProviders}
        onClose={close}
      />
    )
  if (page.kind === "ai")
    return (
      <AIEditor
        key={page.profile?.id ?? "new"}
        profile={page.profile}
        providers={aiProviders.data?.items ?? []}
        loading={aiProviders.isFetching}
        retry={() => void aiProviders.refetch()}
        onClose={close}
      />
    )

  return (
    <Suspense fallback={null}>
      <PreferencesDialog
        open
        activeTab={page.tab}
        theme={props.theme}
        status={props.status}
        restorePending={restore.isPending}
        error={errors.find((item) => item.error)?.error ?? null}
        devices={devices.data?.items ?? []}
        devicesLoading={devices.isPending}
        onRetryDevices={devices.isError ? () => void devices.refetch() : undefined}
        revokingDeviceID={
          revokeDeviceMutation.isPending ? revokeDeviceMutation.variables : undefined
        }
        syncAccounts={syncAccounts.data?.items ?? []}
        syncLoading={syncAccounts.isPending}
        onRetrySync={syncAccounts.isError ? () => void syncAccounts.refetch() : undefined}
        syncPendingID={runSyncMutation.isPending ? runSyncMutation.variables?.accountID : undefined}
        aiProfiles={props.aiProfiles}
        aiUsage={aiUsage.data}
        folders={props.folders}
        subscriptions={props.subscriptions}
        pairingCode={pairingCodeMutation.data}
        pairingCodePending={pairingCodeMutation.isPending}

        onOpenChange={(open) => {
          if (!open) close()
        }}
        onTabChange={changeTab}
        onRestore={(file) => restore.mutate(file)}
        onCreatePairingCode={() => pairingCodeMutation.mutate()}
        onRevokeDevice={(id) => revokeDeviceMutation.mutate(id)}
        onAddSyncAccount={(provider) => show({ kind: "sync", provider, returnTab: page.tab })}
        onEditSyncAccount={(account) =>
          show({ kind: "sync", account, provider: account.provider, returnTab: page.tab })
        }
        onOrganizeLibrary={() => show({ kind: "organize", mode: "all", returnTab: page.tab })}
        onToggleSyncAccount={(accountID, enabled) =>
          toggleSyncMutation.mutate({ accountID, enabled })
        }
        onRunSyncAccount={(accountID, mode) => runSyncMutation.mutate({ accountID, mode })}
        onDeleteSyncAccount={(accountID) =>
          requestConfirmation(t("deleteSyncConfirmation"), () =>
            deleteSyncMutation.mutate(accountID),
          )
        }

        onAddAIProfile={() => show({ kind: "ai", returnTab: page.tab })}
        onEditAIProfile={(profile) => show({ kind: "ai", profile, returnTab: page.tab })}
        onToggleAIProfile={(profileID, enabled) =>
          toggleAIProfileMutation.mutate({ profileID, enabled })
        }
        onDefaultAIProfile={(profileID) => defaultAIProfileMutation.mutate(profileID)}
        onDeleteAIProfile={(profileID) =>
          requestConfirmation(t("deleteAIConfirmation"), () =>
            deleteAIProfileMutation.mutate(profileID),
          )
        }
      />
    </Suspense>
  )
}

function SyncEditor({
  account,
  provider,
  providers,
  onClose,
}: {
  account?: SyncAccount
  provider?: SyncProviderID
  providers: SyncProvider[]
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const save = useMutation({
    mutationFn: (input: Parameters<typeof createSyncAccount>[0]) => {
      if (!account) return createSyncAccount(input)
      const hasCredentials = Object.values(input.credentials).some(
        (value) => typeof value === "string" && value.length > 0,
      )
      const { name, endpoint, allow_private_network, sync_interval_minutes } = input
      return updateSyncAccount(account.id, {
        name,
        endpoint,
        allow_private_network,
        sync_interval_minutes,
        ...(hasCredentials ? { credentials: input.credentials } : {}),
      })
    },
    onSuccess: async () => {
      onClose()
      await queryClient.invalidateQueries({ queryKey: ["sync-accounts"] })
    },
  })
  return (
    <Suspense fallback={null}>
      <SyncAccountDialog
        open
        account={account}
        initialProvider={provider}
        providers={providers}
        pending={save.isPending}
        error={save.error}
        onOpenChange={(open) => {
          if (!open) onClose()
        }}
        onTest={testSyncConnection}
        onSave={(input) => save.mutate(input)}
      />
    </Suspense>
  )
}

function AIEditor({
  profile,
  providers,
  loading,
  retry,
  onClose,
}: {
  profile?: AIProfile
  providers: AIProvider[]
  loading: boolean
  retry: () => void
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const { t } = useTranslation()
  const create = useMutation({
    mutationFn: createAIProfile,
    onSuccess: async () => {
      onClose()
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["ai-profiles"] }),
        queryClient.invalidateQueries({ queryKey: ["ai-usage"] }),
      ])
    },
  })
  const update = useMutation({
    mutationFn: ({ profileID, ...patch }: { profileID: string } & EditAIProfileInput) =>
      updateAIProfile(profileID, patch),
    onSuccess: async () => {
      onClose()
      await queryClient.invalidateQueries({ queryKey: ["ai-profiles"] })
    },
    onError: () => toast(t("aiProfileUpdateFailed")),
  })
  return (
    <Suspense fallback={null}>
      <AIProfileDialog
        open
        profile={profile}
        providers={providers}
        providersLoading={loading}
        onRetryProviders={retry}
        pending={create.isPending || update.isPending}
        error={create.error ?? update.error}
        onOpenChange={(open) => {
          if (!open) onClose()
        }}
        onCreate={(input) => create.mutate(input)}
        onSave={(input) => {
          if (profile) update.mutate({ profileID: profile.id, ...input })
        }}
      />
    </Suspense>
  )
}

type OrganizationProps = FolderActions &
  Pick<
    SettingsProps,
    "folders" | "subscriptions" | "tags" | "savedFilters" | "requestConfirmation"
  > & { mode: "folders" | "all"; onClose: () => void }
function OrganizeLibrary({
  folders,
  tags,
  savedFilters,
  requestConfirmation,
  mode,
  onClose,
  createFolderMutation,
  deleteFolderMutation,
}: OrganizationProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const rules = useQuery({
    queryKey: ["rules"],
    queryFn: ({ signal }) => listRules(signal),
    enabled: mode === "all",
  })
  const createTagMutation = useMutation({
    mutationFn: createTag,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["tags"] }),
  })
  const deleteTagMutation = useMutation({
    mutationFn: deleteTag,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["tags"] }),
  })
  const createRuleMutation = useMutation({
    mutationFn: createRule,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["rules"] }),
  })
  const deleteRuleMutation = useMutation({
    mutationFn: deleteRule,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["rules"] }),
  })
  const createSavedFilterMutation = useMutation({
    mutationFn: createSavedFilter,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["saved-filters"] }),
  })
  const deleteSavedFilterMutation = useMutation({
    mutationFn: deleteSavedFilter,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["saved-filters"] }),
  })

  const operations = [
    createFolderMutation,
    deleteFolderMutation,
    createTagMutation,
    deleteTagMutation,
    createRuleMutation,
    deleteRuleMutation,
    createSavedFilterMutation,
    deleteSavedFilterMutation,
  ]
  return (
    <Suspense fallback={null}>
      <LibraryOrganizationDialog
        open
        mode={mode}
        folders={folders}
        tags={tags}
        savedFilters={savedFilters}
        rules={rules.data?.items ?? []}
        pending={operations.some((op) => op.isPending)}
        error={operations.find((op) => op.error)?.error ?? null}
        onOpenChange={(open) => {
          if (!open) onClose()
        }}
        onCreateFolder={(input) => createFolderMutation.mutate(input)}
        onDeleteFolder={(folderID) =>
          requestConfirmation(t("deleteFolderConfirmation"), () =>
            deleteFolderMutation.mutate(folderID),
          )
        }
        onCreateTag={(input) => createTagMutation.mutate(input)}
        onDeleteTag={(tagID) =>
          requestConfirmation(t("deleteTagConfirmation"), () => deleteTagMutation.mutate(tagID))
        }
        onCreateRule={(input) => createRuleMutation.mutate(input)}
        onDeleteRule={(ruleID) =>
          requestConfirmation(t("deleteRuleConfirmation"), () => deleteRuleMutation.mutate(ruleID))
        }
        onCreateSavedFilter={(input) => createSavedFilterMutation.mutate(input)}
        onDeleteSavedFilter={(filterID) =>
          requestConfirmation(t("deleteFilterConfirmation"), () =>
            deleteSavedFilterMutation.mutate(filterID),
          )
        }
      />
    </Suspense>
  )
}
