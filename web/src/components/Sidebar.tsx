import type { LibraryIndex } from "../lib/folders"
import {
  ArrowsInLineVertical,
  ArrowsOutLineVertical,
  Books,
  CircleNotch,
  Flask,
  Funnel,
  FolderSimplePlus,
  NewspaperClipping,
  Plus,
  Sparkle,
  Star,
  Tag as TagIcon,
  Tray,
} from "@phosphor-icons/react"
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react"

import type { Folder, LibraryScope, SavedFilter, Subscription, Tag, ViewMode } from "../api/types"
import { localizedScopeTitle, useTranslation } from "../lib/i18n"
import { useReaderStore, type AppView } from "../store/reader"
import { HealthButton } from "./SubscriptionHealth"
import { Brand } from "./Brand"
import { FolderContextMenu } from "./FolderContextMenu"
import { PromptDialog } from "./PromptDialog"
import { SubscriptionContextMenu } from "./SubscriptionContextMenu"

import { FolderTree } from "./shell/FolderTree"
import { WorkbenchNavigation } from "./shell/WorkbenchNavigation"
interface SidebarProps {
  onHealth?: () => void
  appView: AppView
  onAppViewChange: (view: AppView) => void
  scope: LibraryScope
  index: LibraryIndex
  tags: Tag[]
  savedFilters: SavedFilter[]
  onScopeChange: (scope: LibraryScope) => void
  onAdd: () => void
  onOrganizeLibrary: () => void
  /**
   * The AI / theme / preferences cluster, owned by AppShell and mounted into
   * the pinned bottom-left block. AppShell hands over `null` below the 900px
   * breakpoint, where this whole aside is `display: none` and the same cluster
   * is rendered into MobileNav instead — two live copies would double every
   * accessible name and every tab stop.
   */
  actions?: ReactNode
  onMarkFeedRead: (feedID: string) => void
  onMarkFolderRead: (folderID: string) => void
  onRefreshFeed: (feedID: string) => void
  onMoveFeed: (feedID: string, folderID: string | null) => void
  onRenameFeed: (feedID: string, name: string) => void
  onRenameFolder: (folderID: string, name: string) => void
  onCreateSubfolder: (parentID: string, name: string) => void
  onDeleteFolder: (folderID: string) => void
  onMoveFolder: (folderID: string, parentID: string | null) => void
  onMergeFeeds: (feedID: string, targetFeedID: string) => void
  onReorderFolder: (folderID: string, targetID: string, before: boolean) => void
  onReorderFeed: (feedID: string, targetID: string, before: boolean) => void
  onDeleteFeed: (feedID: string) => void
  onChangeFeedView: (feedID: string, viewMode: ViewMode) => void
  onChangeFeedRefresh: (
    feedID: string,
    policy: Subscription["refresh_policy"],
    intervalMinutes: number,
  ) => void
}

const workspaceScopes: Array<{ scope: LibraryScope; icon: typeof Sparkle }> = [
  { scope: { kind: "today", title: "Today" }, icon: Sparkle },
  { scope: { kind: "all", title: "All feeds" }, icon: Books },
  { scope: { kind: "unread", title: "Unread" }, icon: Tray },
  { scope: { kind: "saved", title: "Saved" }, icon: Star },
]

export function Sidebar(props: SidebarProps) {
  const { locale, t } = useTranslation()
  const { index } = props
  const activeID = props.scope.kind === "feed" ? props.scope.id : null
  const sourceList = useRef<HTMLDivElement>(null)
  const revealedID = useRef<string | null>(null)
  const openFolders = useReaderStore((state) => state.openFolders)
  const toggleFolder = useReaderStore((state) => state.toggleFolder)
  useEffect(() => {
    if (!activeID || props.appView !== "reader") {
      revealedID.current = null
      return
    }
    if (revealedID.current === activeID) return
    // Jumps from health checks and search should also reveal the selected source.
    const { openFolders, toggleFolder } = useReaderStore.getState()
    const source = index.byFeed.get(activeID)
    if (!source) return
    let parent = source.folder_id
    const seen = new Set<string>()
    while (parent && !seen.has(parent)) {
      seen.add(parent)
      if (openFolders[parent] === false) toggleFolder(parent)
      const current = parent
      parent = index.byID.get(current)?.parent_id ?? null
    }
    const frame = requestAnimationFrame(() => {
      const item = sourceList.current?.querySelector(".feed-row--active")
      if (item) {
        item.scrollIntoView?.({ block: "nearest" })
        revealedID.current = activeID
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [activeID, props.appView, index])
  const sseState = useReaderStore((state) => state.sseState)
  const sidebarDensity = useReaderStore((state) => state.sidebarDensity)
  const setSidebarDensity = useReaderStore((state) => state.setSidebarDensity)
  const [contextMenu, setContextMenu] = useState<
    | {
        kind: "subscription"
        subscription: Subscription
        position: { x: number; y: number }
      }
    | { kind: "folder"; folder: Folder; position: { x: number; y: number } }
    | null
  >(null)
  const openContextMenu = (event: MouseEvent, subscription: Subscription) => {
    event.preventDefault()
    setContextMenu({
      kind: "subscription",
      subscription,
      position: { x: event.clientX, y: event.clientY },
    })
  }
  const openFolderContextMenu = (event: MouseEvent, folder: Folder) => {
    event.preventDefault()
    setContextMenu({
      kind: "folder",
      folder,
      position: { x: event.clientX, y: event.clientY },
    })
  }
  // window.prompt never shows in the desktop WKWebView/WebView2 shell, so the
  // rename and new-subfolder flows run through the in-app PromptDialog instead.
  const [promptState, setPromptState] = useState<
    | { mode: "rename"; kind: "feed"; id: string; currentName: string }
    | { mode: "rename"; kind: "folder"; id: string; currentName: string }
    | { mode: "create"; parentID: string }
    | null
  >(null)
  const submitPrompt = (name: string) => {
    const state = promptState
    setPromptState(null)
    if (!state) return
    if (state.mode === "create") {
      props.onCreateSubfolder(state.parentID, name)
      return
    }
    // Same guard the old requestRename had: an unchanged name is a no-op.
    if (name === state.currentName) return
    if (state.kind === "feed") props.onRenameFeed(state.id, name)
    else props.onRenameFolder(state.id, name)
  }
  const openURL = (value: string | null | undefined) => {
    if (!value) return
    try {
      const parsed = new URL(value)
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return
    } catch {
      return
    }
    window.open(value, "_blank", "noopener,noreferrer")
  }
  return (
    <aside className="sidebar" aria-label={t("primaryNavigation")} data-app-view={props.appView}>
      <div className="sidebar__header">
        <Brand />
      </div>
      <nav className="app-view-switch" aria-label={t("spaces")}>
        <button
          className={
            props.appView === "reader"
              ? "app-view-switch__item app-view-switch__item--active"
              : "app-view-switch__item"
          }
          type="button"
          aria-current={props.appView === "reader" ? "page" : undefined}
          title={t("switchToReader")}
          onClick={() => props.onAppViewChange("reader")}
        >
          <NewspaperClipping
            aria-hidden="true"
            weight={props.appView === "reader" ? "fill" : "regular"}
          />
          <span>{t("reader")}</span>
        </button>
        <button
          className={
            props.appView === "workbench"
              ? "app-view-switch__item app-view-switch__item--active"
              : "app-view-switch__item"
          }
          type="button"
          aria-current={props.appView === "workbench" ? "page" : undefined}
          title={t("switchToWorkbench")}
          onClick={() => props.onAppViewChange("workbench")}
        >
          <Flask aria-hidden="true" weight={props.appView === "workbench" ? "fill" : "regular"} />
          <span>{t("workbench")}</span>
        </button>
      </nav>
      {props.appView === "workbench" && <WorkbenchNavigation />}
      <nav className="workspace-segment" aria-label={t("libraryViews")}>
        {workspaceScopes.map(({ scope, icon: Icon }) => {
          const active = props.scope.kind === scope.kind
          return (
            <button
              className={
                active
                  ? "workspace-segment__item workspace-segment__item--active"
                  : "workspace-segment__item"
              }
              key={scope.kind}
              type="button"
              aria-current={active ? "page" : undefined}
              title={localizedScopeTitle(scope, locale)}
              onClick={() => props.onScopeChange(scope)}
            >
              <Icon aria-hidden="true" weight={active ? "fill" : "regular"} />
              <span className="workspace-segment__label">{localizedScopeTitle(scope, locale)}</span>
            </button>
          )
        })}
      </nav>
      <section
        className="subscription-section"
        aria-labelledby="subscriptions-title"
        data-density={sidebarDensity}
      >
        <div className="library-toolbar">
          <h2 id="subscriptions-title">{t("subscriptions")}</h2>
          {props.onHealth && (
            <HealthButton subscriptions={index.subscriptions} onClick={props.onHealth} />
          )}
          <button
            className="icon-button icon-button--small"
            type="button"
            aria-label={t("sidebarDensity")}
            aria-pressed={sidebarDensity === "compact"}
            title={
              sidebarDensity === "compact"
                ? t("sidebarDensityComfortable")
                : t("sidebarDensityCompact")
            }
            onClick={() =>
              setSidebarDensity(sidebarDensity === "compact" ? "comfortable" : "compact")
            }
          >
            {sidebarDensity === "compact" ? <ArrowsInLineVertical /> : <ArrowsOutLineVertical />}
          </button>
          <button
            className="icon-button icon-button--small"
            type="button"
            aria-label={t("addFeed")}
            title={t("addFeed")}
            onClick={props.onAdd}
          >
            <Plus />
          </button>
          <button
            className="icon-button icon-button--small"
            type="button"
            aria-label={t("addFolder")}
            title={t("addFolder")}
            onClick={props.onOrganizeLibrary}
          >
            <FolderSimplePlus />
          </button>
        </div>
        <div className="subscription-scroll" ref={sourceList}>
          {props.savedFilters.length > 0 && (
            <div className="library-group">
              <h3>{t("filters")}</h3>
              {props.savedFilters.map((filter) => {
                const active = props.scope.kind === "filter" && props.scope.id === filter.id
                return (
                  <button
                    className={active ? "folder-row folder-row--active" : "folder-row"}
                    type="button"
                    aria-current={active ? "page" : undefined}
                    key={filter.id}
                    onClick={() =>
                      props.onScopeChange({
                        kind: "filter",
                        id: filter.id,
                        title: filter.name,
                        query: filter.query,
                      })
                    }
                  >
                    <Funnel aria-hidden="true" />
                    <span>{filter.name}</span>
                  </button>
                )
              })}
            </div>
          )}
          {props.tags.length > 0 && (
            <div className="library-group">
              <h3>{t("tags")}</h3>
              {props.tags.map((tag) => {
                const active = props.scope.kind === "tag" && props.scope.id === tag.id
                return (
                  <button
                    className={active ? "folder-row folder-row--active" : "folder-row"}
                    type="button"
                    aria-current={active ? "page" : undefined}
                    key={tag.id}
                    onClick={() =>
                      props.onScopeChange({ kind: "tag", id: tag.id, title: tag.name })
                    }
                  >
                    <span
                      className="sidebar-tag-mark"
                      style={tag.color ? { backgroundColor: tag.color } : undefined}
                    >
                      <TagIcon aria-hidden="true" />
                    </span>
                    <span>{tag.name}</span>
                  </button>
                )
              })}
            </div>
          )}
          <div className="library-group library-group--tree">
            <FolderTree
              index={index}
              scope={props.scope}
              openFolders={openFolders}
              onToggleFolder={toggleFolder}
              onScopeChange={props.onScopeChange}
              onContextMenu={openContextMenu}
              onFolderContextMenu={openFolderContextMenu}
              onMoveFeed={props.onMoveFeed}
              onMoveFolder={props.onMoveFolder}
              onMergeFeeds={props.onMergeFeeds}
              onReorderFolder={props.onReorderFolder}
              onReorderFeed={props.onReorderFeed}
            />
            {index.folders.length === 0 && index.subscriptions.length === 0 && (
              <div className="sidebar-library-empty">
                <Tray aria-hidden="true" />
                <span>{t("noSubscriptions")}</span>
              </div>
            )}
          </div>
        </div>
      </section>
      {/* Pinned under `.subscription-section`, which owns the free flex space:
          this block is `flex: 0 0 auto`, so the cluster stays at the sidebar's
          bottom-left while the feed tree scrolls above it. */}
      {props.actions ? <div className="sidebar__actions">{props.actions}</div> : null}
      {sseState === "reconnecting" && (
        <footer className="sidebar__footer" role="status">
          <span className="server-state">
            <CircleNotch className="spin server-state__indicator" aria-hidden="true" />
            <strong>{t("reconnecting")}</strong>
          </span>
        </footer>
      )}
      {contextMenu?.kind === "subscription" && (
        <SubscriptionContextMenu
          subscription={contextMenu.subscription}
          folders={index.folders}
          position={contextMenu.position}
          onClose={() => setContextMenu(null)}
          onRename={() =>
            setPromptState({
              mode: "rename",
              kind: "feed",
              id: contextMenu.subscription.feed_id,
              currentName: contextMenu.subscription.title,
            })
          }
          onMarkRead={() => props.onMarkFeedRead(contextMenu.subscription.feed_id)}
          onRefresh={() => props.onRefreshFeed(contextMenu.subscription.feed_id)}
          onMove={(folderID) => props.onMoveFeed(contextMenu.subscription.feed_id, folderID)}
          onDelete={() => props.onDeleteFeed(contextMenu.subscription.feed_id)}
          onOpenSource={() => openURL(contextMenu.subscription.feed_url)}
          onOpenWebsite={() => openURL(contextMenu.subscription.site_url)}
          onCopyID={() => void navigator.clipboard?.writeText(contextMenu.subscription.feed_id)}
          onChangeView={(viewMode) =>
            props.onChangeFeedView(contextMenu.subscription.feed_id, viewMode)
          }
          onChangeRefresh={(policy, intervalMinutes) =>
            props.onChangeFeedRefresh(contextMenu.subscription.feed_id, policy, intervalMinutes)
          }
        />
      )}
      {contextMenu?.kind === "folder" && (
        <FolderContextMenu
          folder={contextMenu.folder}
          position={contextMenu.position}
          onClose={() => setContextMenu(null)}
          onRename={() =>
            setPromptState({
              mode: "rename",
              kind: "folder",
              id: contextMenu.folder.id,
              currentName: contextMenu.folder.name,
            })
          }
          onNewSubfolder={() => setPromptState({ mode: "create", parentID: contextMenu.folder.id })}
          onMarkAllRead={() => props.onMarkFolderRead(contextMenu.folder.id)}
          onDelete={() => props.onDeleteFolder(contextMenu.folder.id)}
        />
      )}
      <PromptDialog
        open={promptState !== null}
        title={promptState?.mode === "create" ? t("newSubfolder") : t("rename")}
        label={
          promptState?.mode === "rename" && promptState.kind === "feed"
            ? t("feedName")
            : t("folderName")
        }
        initialValue={promptState?.mode === "rename" ? promptState.currentName : ""}
        submitLabel={promptState?.mode === "create" ? t("newSubfolder") : t("rename")}
        cancelLabel={t("cancel")}
        onSubmit={submitPrompt}
        onCancel={() => setPromptState(null)}
      />
    </aside>
  )
}
