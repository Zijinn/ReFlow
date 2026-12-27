import { CircleNotch, WarningCircle } from "@phosphor-icons/react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { lazy, Suspense, useCallback, useMemo, useRef, useState, type ReactNode } from "react"

import {
  AI_CONTEXT_CAP,
  listFolders,
  listSavedFilters,
  listAIProfiles,
  listSubscriptions,
  listTags,
} from "../api/client"
import type { AIProfile, Entry, Folder, LibraryScope, Subscription } from "../api/types"
import { indexLibrary } from "../lib/folders"
import { useTranslation } from "../lib/i18n"
import { flushMutationOutbox } from "../offline/database"
import { useReaderStore } from "../store/reader"
import { Sidebar } from "./Sidebar"
import { ShellActions } from "./ShellActions"
import { SubscriptionHealth } from "./SubscriptionHealth"
import { TimelinePane } from "./TimelinePane"
import { ConfirmDialog } from "./ConfirmDialog"
import { OfflineRecoveryDialog } from "./OfflineRecoveryDialog"
import { MobileNav } from "./MobileNav"
import { MobileLibraryDialog } from "./MobileLibraryDialog"
import { PaneDivider } from "./PaneDivider"
import { Toaster } from "./Toaster"
import { WorkspaceHeader } from "./WorkspaceHeader"
import { AIWorkbench } from "./AIWorkbench"
import type { PanelRequest } from "./workbench/ResearchPanel"
import "./workbench/research-panel.css"

import { useWorkspaceLayout } from "./shell/useWorkspaceLayout"
import { useReaderKeys } from "./shell/useReaderKeys"
import { useLibrarySession, type BootstrapState } from "./shell/useLibrarySession"
import { useReading } from "./shell/useReading"
import { useReaderAutomation } from "./shell/useReaderAutomation"
import { useSubscriptions } from "./shell/useSubscriptions"
import { SettingsDialogs, type SettingsPage } from "./shell/SettingsDialogs"
import { AddSubscription } from "./shell/AddSubscription"
const OfflineReader = lazy(() =>
  import("./OfflineReader").then((module) => ({ default: module.OfflineReader })),
)
const ReaderPane = lazy(() =>
  import("./ReaderPane").then((module) => ({ default: module.ReaderPane })),
)
const CommandPalette = lazy(() =>
  import("./CommandPalette").then((module) => ({ default: module.CommandPalette })),
)
const PairDeviceDialog = lazy(() =>
  import("./PairDeviceDialog").then((module) => ({ default: module.PairDeviceDialog })),
)
const ResearchPanel = lazy(() => import("./workbench/ResearchPanel"))
const Workbench = lazy(() =>
  import("./workbench/Workbench").then((module) => ({ default: module.Workbench })),
)

const EMPTY_FOLDERS: Folder[] = []
const EMPTY_SUBSCRIPTIONS: Subscription[] = []
const EMPTY_PROFILES: AIProfile[] = []

function useCatalog(libraryEnabled: boolean) {
  const subscriptions = useQuery({
    queryKey: ["subscriptions"],
    queryFn: ({ signal }) => listSubscriptions(signal),
    enabled: libraryEnabled,
  })
  const folders = useQuery({
    queryKey: ["folders"],
    queryFn: ({ signal }) => listFolders(signal),
    enabled: libraryEnabled,
  })
  const tags = useQuery({
    queryKey: ["tags"],
    queryFn: ({ signal }) => listTags(signal),
    enabled: libraryEnabled,
  })
  const savedFilters = useQuery({
    queryKey: ["saved-filters"],
    queryFn: ({ signal }) => listSavedFilters(signal),
    enabled: libraryEnabled,
  })
  const aiProfiles = useQuery({
    queryKey: ["ai-profiles"],
    queryFn: ({ signal }) => listAIProfiles(signal),
    enabled: libraryEnabled,
  })

  const libraryFolders = folders.data?.items ?? EMPTY_FOLDERS
  const sources = subscriptions.data?.items ?? EMPTY_SUBSCRIPTIONS
  const profiles = aiProfiles.data?.items ?? EMPTY_PROFILES
  const library = {
    folders: libraryFolders,
    subscriptions: sources,
    tags: tags.data?.items ?? [],
    savedFilters: savedFilters.data?.items ?? [],
  }

  const index = useMemo(() => indexLibrary(libraryFolders, sources), [libraryFolders, sources])
  return { subscriptions, profiles, library, index }
}
export function AppShell() {
  const queryClient = useQueryClient()
  const scope = useReaderStore((state) => state.scope)
  const search = useReaderStore((state) => state.search)
  const mobileReaderOpen = useReaderStore((state) => state.mobileReaderOpen)
  const setScope = useReaderStore((state) => state.setScope)
  const selectEntry = useReaderStore((state) => state.selectEntry)
  const setSearch = useReaderStore((state) => state.setSearch)
  const shortcuts = useReaderStore((state) => state.shortcuts)
  const appView = useReaderStore((state) => state.appView)
  const setAppView = useReaderStore((state) => state.setAppView)
  const { t } = useTranslation()
  const [healthOpen, setHealthOpen] = useState(false)
  const [addOpen, setAddOpen] = useState(false)
  const [settings, setSettings] = useState<SettingsPage | null>(null)
  const openPreferences = () => setSettings({ kind: "preferences", tab: "interface" })
  const configureAI = () => setSettings({ kind: "ai" })
  const [commandOpen, setCommandOpen] = useState(false)
  const [panel, setPanel] = useState<PanelRequest | null>(null)
  const [jump, setJump] = useState<{ sequence: number; paperID?: string; message?: string }>({
    sequence: 0,
  })
  const consumeJump = useCallback(() => {
    setJump((prev) => (prev.paperID ? { sequence: prev.sequence } : prev))
  }, [])
  const [pendingConfirmation, setPendingConfirmation] = useState<{
    message: string
    action: () => void
  } | null>(null)
  const [mobileLibraryOpen, setMobileLibraryOpen] = useState(false)
  const [aiOpen, setAIOpen] = useState(false)
  const requestConfirmation = useCallback((message: string, action: () => void) => {
    setPendingConfirmation({ message, action })
  }, [])

  const {
    theme,
    setTheme,
    aiPanelWidth,
    setAIPanelWidth,
    isDesktopShell,
    shellRef,
    shellStyle,
    divider,
  } = useWorkspaceLayout()
  const attempts = useRef(new Set<string>())
  const resetLibrary = useCallback(() => {
    selectEntry(null)
    setScope({ kind: "today", title: "Today" })
    attempts.current.clear()
  }, [selectEntry, setScope])

  const session = useLibrarySession(resetLibrary)
  const { status, online, libraryEnabled, boundEpoch, recoverLibrary, invalidateLibrary } = session
  const catalog = useCatalog(libraryEnabled)
  const { library, profiles } = catalog
  const { folders: libraryFolders } = library
  const reading = useReading({
    enabled: libraryEnabled,
    boundEpoch,
    recoverLibrary,
    invalidateLibrary,
    requestConfirmation,
  })

  const { entries, selectedEntry, aiLanguage, mutateState, markCurrentViewRead, markReadMutation } =
    reading
  useReaderAutomation({
    profiles,
    entries,
    selectedEntry,
    index: catalog.index,
    attempts,
    aiLanguage,
  })
  useReaderKeys(entries, reading.selectedIndex, mutateState, setCommandOpen)
  const { actions, refreshPending, createFolderMutation, deleteFolderMutation } = useSubscriptions({
    index: catalog.index,
    invalidateLibrary,
    requestConfirmation,
  })

  if (!libraryEnabled) return <LibraryStartup session={session} />
  function openMobileScope(next: LibraryScope) {
    setScope(next)
    setAppView("reader")
  }

  const shellActions = (
    <ShellActions
      theme={theme}
      onThemeChange={setTheme}
      aiOpen={aiOpen}
      onAI={() => setAIOpen((open) => !open)}
      onPreferences={openPreferences}
    />
  )

  return (
    <>
      <a className="skip-link" href="#main-content">
        {t("skipToContent")}
      </a>
      <main
        ref={shellRef}
        id="main-content"
        tabIndex={-1}
        style={shellStyle}
        className={mobileReaderOpen ? "app-shell app-shell--reader-open" : "app-shell"}
      >
        <Sidebar
          onHealth={() => setHealthOpen(true)}
          appView={appView}
          onAppViewChange={setAppView}
          scope={scope}
          index={catalog.index}
          tags={library.tags}
          savedFilters={library.savedFilters}
          {...actions}
          actions={isDesktopShell ? shellActions : null}
          onScopeChange={setScope}
          onAdd={() => setAddOpen(true)}

          onOrganizeLibrary={() => setSettings({ kind: "organize", mode: "folders" })}
          onMarkFeedRead={(feedID) =>
            markReadMutation.mutate({ target: { kind: "feed", id: feedID, title: "" } })
          }
          onMarkFolderRead={(folderID) =>
            markReadMutation.mutate({ target: { kind: "folder", id: folderID, title: "" } })
          }
        />
        <section className="workspace">
          {appView === "workbench" ? (
            <Suspense
              fallback={<ReaderPlaceholder label={t("workbench")} message={t("workbench")} />}
            >
              <Workbench
                key={jump.sequence}
                onJumpConsumed={consumeJump}
                initialPaperID={jump.paperID}
                initialMessage={jump.message}
                onPanel={(page, paperID) => setPanel({ page, paperID })}
                aiOpen={aiOpen}
                aiProfiles={profiles}
                aiPanelWidth={aiPanelWidth}
                onAIPanelWidthChange={setAIPanelWidth}
                onAskAI={() => setAIOpen(true)}
                onCloseAI={() => setAIOpen(false)}
                onConfigureAI={configureAI}

                onOpenPreferences={() => setSettings({ kind: "preferences", tab: "tags" })}
                onOpenReader={() => setAppView("reader")}
              />
            </Suspense>
          ) : (
            <>
              <WorkspaceHeader
                onGlobalSearch={() => setPanel({ page: "globalSearch", query: search })}
                onOpenWorkbench={isDesktopShell ? undefined : () => setAppView("workbench")}
                scope={scope}
                search={search}
                searchShortcut={shortcuts.search}
                onSearchChange={setSearch}
                onAdd={() => setAddOpen(true)}
              />

              <ReadingPanes
                catalog={catalog}
                reading={reading}
                onAdd={() => setAddOpen(true)}
                onHealth={() => setHealthOpen(true)}
                onLink={(source) => setPanel({ page: "researchArchive", source })}
                refreshPending={refreshPending}
                refreshFeed={actions.onRefreshFeed}
                aiOpen={aiOpen}
                setAIOpen={setAIOpen}
                configureAI={configureAI}
              />
            </>
          )}
        </section>

        <PaneDivider {...divider("sidebar")} />
        {appView === "reader" && <PaneDivider {...divider("timeline")} />}
        <MobileNav
          scope={appView === "reader" ? scope : null}
          onScopeChange={openMobileScope}
          onLibrary={() => setMobileLibraryOpen(true)}
          actions={isDesktopShell ? null : shellActions}
        />
        <MobileLibraryDialog
          open={mobileLibraryOpen}
          scope={scope}
          {...library}
          onOpenChange={setMobileLibraryOpen}
          onScopeChange={openMobileScope}
        />
        {!online && <div className="offline-banner">{t("offlineMode")}</div>}
        <OfflineRecoveryDialog
          onRecovered={async () => {
            const completed = await flushMutationOutbox()
            if (completed > 0) await queryClient.invalidateQueries()
          }}
        />
        <Toaster />

        <AddSubscription open={addOpen} folders={libraryFolders} onOpenChange={setAddOpen} />
        {settings && (
          <SettingsDialogs
            {...library}
            page={settings}
            show={setSettings}
            theme={theme}
            status={status.data}
            aiProfiles={profiles}
            recoverLibrary={recoverLibrary}
            createFolderMutation={createFolderMutation}
            deleteFolderMutation={deleteFolderMutation}
            requestConfirmation={requestConfirmation}
          />
        )}
        {panel && (
          <Suspense fallback={null}>
            <ResearchPanel
              request={panel}
              onClose={() => setPanel(null)}
              onEntry={(id) => {
                setPanel(null)
                setScope({ kind: "all", title: "All feeds" })
                setSearch("")
                setAppView("reader")
                selectEntry(id)
              }}
              onPaper={(paper, message) => {
                const store = useReaderStore.getState()
                store.setWorkbenchModule("research")
                store.setWorkbenchTab(paper.kind)
                setJump((prev) => ({ sequence: prev.sequence + 1, paperID: paper.id, message }))
                if (message) setAIOpen(true)
                setPanel(null)
                setAppView("workbench")
              }}
              onTask={(kind, id) => {
                const store = useReaderStore.getState()
                store.setWorkbenchModule("tasks")
                store.setTaskView(kind === "quick" ? "quick" : "long")
                store.setTaskFocus({ kind, id })
                setJump((prev) => ({ sequence: prev.sequence + 1 }))
                setAppView("workbench")
                setPanel(null)
              }}
            />
          </Suspense>
        )}
        {commandOpen && (
          <Suspense fallback={null}>
            <CommandPalette
              open={commandOpen}
              shortcuts={shortcuts}
              onOpenChange={setCommandOpen}
              onScopeChange={setScope}
              onAdd={() => setAddOpen(true)}
              onPreferences={openPreferences}
              onMarkAllRead={markCurrentViewRead}
              onFocusSearch={() =>
                document.querySelector<HTMLInputElement>("#library-search")?.focus()
              }
            />
          </Suspense>
        )}
        {healthOpen && (
          <SubscriptionHealth
            index={catalog.index}
            focusID={scope.kind === "feed" ? scope.id : undefined}
            onClose={() => setHealthOpen(false)}
            onSelect={(source) => {
              setHealthOpen(false)
              setSearch("")
              setScope({ kind: "feed", id: source.feed_id, title: source.title })
            }}
          />
        )}
      </main>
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

function LibraryStartup({ session }: { session: ReturnType<typeof useLibrarySession> }) {
  const { t } = useTranslation()
  const { status, online, bootstrapState, epochError, pairMutation } = session
  if (
    (!online && status.isPending) ||
    (bootstrapState === "error" && status.error instanceof TypeError)
  ) {
    return (
      <Suspense
        fallback={
          <main className="bootstrap-state" role="status">
            {t("loadingArticles")}
          </main>
        }
      >
        <OfflineReader retry={() => void status.refetch()} retrying={status.isFetching} />
      </Suspense>
    )
  }

  return (
    <BootstrapBoundary
      state={bootstrapState === "ready" ? (epochError ? "error" : "loading") : bootstrapState}
      error={epochError ?? status.error}
      retrying={status.isFetching}
      onRetry={() => void status.refetch()}
      pairing={
        <Suspense fallback={null}>
          <PairDeviceDialog
            open
            pending={pairMutation.isPending}
            error={pairMutation.error}
            onPair={(code, name, platform) => pairMutation.mutate({ code, name, platform })}
          />
        </Suspense>
      }
    />
  )
}

interface ReadingPanesProps {
  catalog: ReturnType<typeof useCatalog>
  reading: ReturnType<typeof useReading>
  onAdd: () => void
  onHealth: () => void
  onLink: (source: NonNullable<PanelRequest["source"]>) => void
  refreshPending: boolean
  refreshFeed: (feedID: string) => void
  aiOpen: boolean
  setAIOpen: React.Dispatch<React.SetStateAction<boolean>>
  configureAI: () => void
}

function ReadingPanes({
  catalog,
  reading,
  onAdd,
  onHealth,
  onLink,
  refreshPending,
  refreshFeed,
  aiOpen,
  setAIOpen,
  configureAI,
}: ReadingPanesProps) {
  const { t } = useTranslation()
  const { subscriptions, profiles, index, library } = catalog
  const scope = useReaderStore((state) => state.scope)
  const selectedEntryID = useReaderStore((state) => state.selectedEntryID)
  const viewMode = useReaderStore((state) => state.viewMode)
  const setScope = useReaderStore((state) => state.setScope)
  const selectEntry = useReaderStore((state) => state.selectEntry)
  const setSearch = useReaderStore((state) => state.setSearch)
  const closeMobileReader = useReaderStore((state) => state.closeMobileReader)
  const {
    entries,
    entriesQuery,
    entryDetail,
    selectedEntry,
    deferredSearch,
    sourceCounts,
    canMarkRead,
    markCurrentViewRead,
    markReadMutation,
    mutationPending,
    tagMutation,
    readabilityMutation,
    mutateState,
    autoMarkRead,
  } = reading
  const toggleStar = useCallback(
    (entry: Entry) => mutateState(entry, { is_starred: !entry.state.is_starred }),
    [mutateState],
  )
  const selectedFeedIconURL = selectedEntry
    ? (index.byFeed.get(selectedEntry.feed_id)?.icon_url ?? null)
    : null

  return (
    <div className={aiOpen ? "workspace-body workspace-body--ai-open" : "workspace-body"}>
      <TimelinePane
        onHealth={onHealth}
        scope={scope}
        entries={entries}
        sourceCounts={sourceCounts}
        search={deferredSearch}
        onClearSearch={() => setSearch("")}
        index={index}
        selectedIndex={reading.selectedIndex}
        viewMode={viewMode}
        isLoading={entriesQuery.isPending || (entries.length === 0 && subscriptions.isPending)}
        isFetchingNext={entriesQuery.isFetchingNextPage}
        hasNextPage={entriesQuery.hasNextPage}
        error={entriesQuery.error ?? (entries.length === 0 ? subscriptions.error : null)}
        markReadPending={markReadMutation.isPending}
        markReadDisabled={!canMarkRead}
        refreshPending={refreshPending}
        onScopeChange={setScope}
        onSelect={selectEntry}
        onAdd={onAdd}
        onRetry={() => {
          if (subscriptions.isError) void subscriptions.refetch()
          void entriesQuery.refetch()
        }}
        onLoadMore={() => void entriesQuery.fetchNextPage()}
        onMarkAllRead={markCurrentViewRead}
        onRefresh={refreshFeed}
        onToggleStar={toggleStar}
      />
      {selectedEntryID === null ? (
        <ReaderPlaceholder label={t("reader")} message={t("selectArticle")} />
      ) : (
        <Suspense
          fallback={<ReaderPlaceholder label={t("reader")} message={t("loadingArticle")} />}
        >
          <ReaderPane
            onLinkPaper={onLink}
            key={selectedEntryID}
            summary={selectedEntry}
            detail={entryDetail.data}
            isLoading={entryDetail.isPending}
            error={entryDetail.error}
            mutationPending={mutationPending}
            readabilityPending={readabilityMutation.isPending}
            aiProfiles={profiles}
            tags={library.tags}
            feedIconURL={selectedFeedIconURL}
            onBack={closeMobileReader}
            onRetry={() => void entryDetail.refetch()}
            onStateChange={mutateState}
            onAutoMarkRead={autoMarkRead}
            onTagsChange={(entryID, tagIDs) => tagMutation.mutate({ entryID, tagIDs })}
            onFetchReadability={(entryID) => readabilityMutation.mutate(entryID)}
            onConfigureAI={configureAI}
            aiOpen={aiOpen}
            onToggleAI={() => setAIOpen((open) => !open)}
          />
        </Suspense>
      )}
      {aiOpen && (
        <ReaderAssistant
          entries={entries}
          profiles={profiles}
          onClose={() => setAIOpen(false)}
          configureAI={configureAI}
        />
      )}
    </div>
  )
}

function ReaderAssistant({
  entries,
  profiles,
  onClose,
  configureAI,
}: {
  entries: ReturnType<typeof useReading>["entries"]
  profiles: AIProfile[]
  onClose: () => void
  configureAI: () => void
}) {
  const { t } = useTranslation()
  const aiPanelWidth = useReaderStore((state) => state.aiPanelWidth)
  const setAIPanelWidth = useReaderStore((state) => state.setAIPanelWidth)
  const scope = useReaderStore((state) => state.scope)
  const selectedEntryID = useReaderStore((state) => state.selectedEntryID)

  return (
    <AIWorkbench
      key={selectedEntryID ?? `library-${scope.kind}-${"id" in scope ? scope.id : "all"}`}
      entryID={selectedEntryID ?? undefined}
      entryIDs={
        selectedEntryID ? undefined : entries.slice(0, AI_CONTEXT_CAP).map((entry) => entry.id)
      }
      contextTotal={selectedEntryID ? undefined : entries.length}
      profiles={profiles}
      width={aiPanelWidth}
      contextLabel={selectedEntryID ? t("privateToArticle") : t("currentLibraryContext")}
      initialMode="chat"
      onWidthChange={setAIPanelWidth}
      onClose={onClose}
      onConfigure={configureAI}
    />
  )
}
function BootstrapBoundary(props: {
  state: BootstrapState
  error: Error | null
  retrying: boolean
  onRetry: () => void
  pairing: ReactNode
}) {
  const { t } = useTranslation()
  if (props.state === "pairing") return props.pairing
  if (props.state === "loading") {
    return (
      <main className="bootstrap-state" aria-label={t("loadingLibrary")}>
        <CircleNotch className="spin bootstrap-state__icon" aria-hidden="true" />
        <h1>{t("loadingLibrary")}</h1>
        <p>{t("loadingLibraryDescription")}</p>
      </main>
    )
  }
  const unavailable = props.state === "database-unavailable"
  return (
    <main className="bootstrap-state" role="alert">
      <WarningCircle className="bootstrap-state__icon" aria-hidden="true" />
      <h1>{t(unavailable ? "databaseUnavailable" : "serverUnavailable")}</h1>
      <p>
        {unavailable
          ? t("databaseUnavailableDescription")
          : props.error?.message || t("serverUnavailableDescription")}
      </p>
      <button
        className="button button--primary"
        type="button"
        disabled={props.retrying}
        onClick={props.onRetry}
      >
        {props.retrying && <CircleNotch className="spin" aria-hidden="true" />}
        {t("retry")}
      </button>
    </main>
  )
}

function ReaderPlaceholder(props: { label: string; message: string }) {
  return (
    <article className="reader reader--placeholder" aria-label={props.label}>
      <div className="reader__placeholder">
        <span className="reader-placeholder-mark" aria-hidden="true" />
        <p>{props.message}</p>
      </div>
    </article>
  )
}
