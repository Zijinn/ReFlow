import { CaretDown, CaretRight, FolderOpen, WarningCircle } from "@phosphor-icons/react"
import { useMemo, useState, type DragEvent, type MouseEvent } from "react"

import type { Folder, LibraryScope, Subscription } from "../../api/types"
import { useTranslation } from "../../lib/i18n"
import { isStale, needsAttention } from "../../lib/feedHealth"
import { type LibraryIndex, folderSubtree, libraryRows } from "../../lib/folders"

type DragItem = { type: "subscription" | "folder"; id: string }
type DropPosition = "before" | "after" | "inside"
type DropIndicator = { id: string; position: DropPosition }

const DRAG_MIME = "application/x-reflow-library"

export function FolderTree(props: {
  index: LibraryIndex
  scope: LibraryScope
  openFolders: Record<string, boolean>
  onToggleFolder: (folderID: string) => void
  onScopeChange: (scope: LibraryScope) => void
  onContextMenu: (event: MouseEvent, subscription: Subscription) => void
  onFolderContextMenu: (event: MouseEvent, folder: Folder) => void
  onMoveFeed: (feedID: string, folderID: string | null) => void
  onMoveFolder: (folderID: string, parentID: string | null) => void
  onMergeFeeds: (feedID: string, targetFeedID: string) => void
  onReorderFolder: (folderID: string, targetID: string, before: boolean) => void
  onReorderFeed: (feedID: string, targetID: string, before: boolean) => void
}) {
  const { t } = useTranslation()
  const [dragging, setDragging] = useState<DragItem | null>(null)
  const [dropIndicator, setDropIndicator] = useState<DropIndicator | null>(null)

  const { index } = props
  const rows = useMemo(() => libraryRows(index, props.openFolders), [index, props.openFolders])
  const draggedFolder = dragging?.type === "folder" ? dragging.id : null
  const blocked = useMemo(
    () => folderSubtree(index.children, draggedFolder ? [draggedFolder] : []),
    [index, draggedFolder],
  )
  const dragPayload = (event: DragEvent): DragItem | null => {
    try {
      return JSON.parse(event.dataTransfer.getData(DRAG_MIME)) as DragItem
    } catch {
      return null
    }
  }
  const allowDrop = (event: DragEvent) => {
    event.preventDefault()
    event.dataTransfer.dropEffect = "move"
  }
  const clearDragState = () => {
    setDragging(null)
    setDropIndicator(null)
  }
  const clearDropIndicator = (event: DragEvent) => {
    const nextTarget = event.relatedTarget
    if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) return
    setDropIndicator(null)
  }
  const dropZone = (event: DragEvent): "before" | "after" | "merge" => {
    const rect = event.currentTarget.getBoundingClientRect()
    const ratio = (event.clientY - rect.top) / rect.height
    if (ratio < 0.28) return "before"
    if (ratio > 0.72) return "after"
    return "merge"
  }
  const startDrag = (event: DragEvent, item: DragItem) => {
    event.dataTransfer.effectAllowed = "move"
    event.dataTransfer.setData(DRAG_MIME, JSON.stringify(item))
    setDragging(item)
  }

  const renderSubscription = (subscription: Subscription, depth: number) => {
    const active = props.scope.kind === "feed" && props.scope.id === subscription.feed_id
    const indicator =
      dropIndicator?.id === `subscription:${subscription.feed_id}` ? dropIndicator.position : null
    const draggable = dragging?.type === "subscription" && dragging.id !== subscription.feed_id
    return (
      <button
        className={[
          "feed-row feed-row--nested",
          active ? "feed-row--active" : "",
          indicator ? `library-drop-target library-drop-target--${indicator}` : "",
        ]
          .filter(Boolean)
          .join(" ")}
        style={{
          paddingLeft: `calc(var(--tree-pad, var(--space-5)) + ${Math.min(depth, 5)} * var(--tree-step, var(--space-7)))`,
        }}
        key={subscription.id}
        title={subscription.title}
        data-unread={subscription.unread_count > 0}
        type="button"
        draggable
        aria-current={active ? "page" : undefined}
        onDragStart={(event) =>
          startDrag(event, { type: "subscription", id: subscription.feed_id })
        }
        onDragEnd={clearDragState}
        onDragOver={(event) => {
          allowDrop(event)
          if (!draggable) return
          const zone = dropZone(event)
          setDropIndicator({
            id: `subscription:${subscription.feed_id}`,
            position: zone === "merge" ? "inside" : zone,
          })
        }}
        onDragLeave={clearDropIndicator}
        onDrop={(event) => {
          event.preventDefault()
          event.stopPropagation()
          clearDragState()
          const source = dragPayload(event)
          if (!source || source.type !== "subscription" || source.id === subscription.feed_id)
            return
          const zone = dropZone(event)
          if (zone === "merge") {
            props.onMergeFeeds(source.id, subscription.feed_id)
            return
          }
          const sourceItem = index.byFeed.get(source.id)
          if (sourceItem && sourceItem.folder_id !== subscription.folder_id) {
            props.onMoveFeed(source.id, subscription.folder_id)
          } else {
            props.onReorderFeed(source.id, subscription.feed_id, zone === "before")
          }
        }}
        onClick={() =>
          props.onScopeChange({ kind: "feed", id: subscription.feed_id, title: subscription.title })
        }
        onContextMenu={(event) => props.onContextMenu(event, subscription)}
      >
        <span className="feed-row__mark" aria-hidden="true">
          <span>{subscription.title.slice(0, 1).toUpperCase()}</span>
          {subscription.icon_url && (
            <img
              key={subscription.icon_url}
              src={subscription.icon_url}
              alt=""
              loading="lazy"
              referrerPolicy="no-referrer"
              onLoad={(event) => {
                event.currentTarget.dataset.loaded = "true"
              }}
              onError={(event) => {
                delete event.currentTarget.dataset.loaded
              }}
            />
          )}
        </span>
        <span className="feed-row__title">{subscription.title}</span>
        {needsAttention(subscription) && (
          <span
            className="feed-row__alert"
            role="img"
            data-covered={Boolean(
              subscription.supplement?.active && !subscription.supplement.last_error,
            )}
            aria-label={subscription.failure_count ? t("feedFailing") : t("oldContent")}
            title={
              isStale(subscription) || !subscription.failure_count
                ? t("oldContent")
                : `${t("feedFailing")} ×${subscription.failure_count}${
                    subscription.last_error_message
                      ? ` · ${t("feedFailingDetail")}: ${subscription.last_error_message}`
                      : ""
                  }`
            }
          >
            <WarningCircle weight="fill" />
          </span>
        )}
        {!subscription.hide_from_timeline && (
          <span className="feed-row__count">{subscription.unread_count}</span>
        )}
      </button>
    )
  }

  const renderFolder = ({
    item: folder,
    depth,
    hasChildren,
    unread,
    expanded,
  }: Extract<(typeof rows)[number], { kind: "folder" }>) => {
    const active = props.scope.kind === "folder" && props.scope.id === folder.id
    const indicator = dropIndicator?.id === `folder:${folder.id}` ? dropIndicator.position : null

    const draggingBlocked = blocked.has(folder.id)
    return (
      <div
        className={[
          "folder-tree-row",
          indicator ? `library-drop-target library-drop-target--${indicator}` : "",
        ]
          .filter(Boolean)
          .join(" ")}
        key={folder.id}
        style={{
          paddingLeft: `calc(var(--tree-pad, var(--space-5)) + ${Math.min(depth, 5)} * var(--tree-step, var(--space-7)))`,
        }}
        draggable
        onDragStart={(event) => startDrag(event, { type: "folder", id: folder.id })}
        onDragEnd={clearDragState}
        onDragOver={(event) => {
          allowDrop(event)
          if (!dragging || draggingBlocked) return
          if (dragging.type === "subscription") {
            setDropIndicator({ id: `folder:${folder.id}`, position: "inside" })
            return
          }
          const zone = dropZone(event)
          setDropIndicator({
            id: `folder:${folder.id}`,
            position: zone === "merge" ? "inside" : zone,
          })
        }}
        onDragLeave={clearDropIndicator}
        onDrop={(event) => {
          event.preventDefault()
          event.stopPropagation()
          clearDragState()
          const source = dragPayload(event)
          if (!source || source.id === folder.id) return
          if (source.type === "subscription") {
            props.onMoveFeed(source.id, folder.id)
            return
          }
          if (
            (source.id === draggedFolder
              ? blocked
              : folderSubtree(index.children, [source.id])
            ).has(folder.id)
          )
            return
          const zone = dropZone(event)
          if (zone === "merge") {
            props.onMoveFolder(source.id, folder.id)
            return
          }
          const sourceFolder = index.byID.get(source.id)
          if (sourceFolder && sourceFolder.parent_id !== folder.parent_id) {
            props.onMoveFolder(source.id, folder.parent_id ?? null)
            return
          }
          props.onReorderFolder(source.id, folder.id, zone === "before")
        }}
        onContextMenu={(event) => props.onFolderContextMenu(event, folder)}
      >
        <button
          className={active ? "folder-row folder-row--active" : "folder-row"}
          type="button"
          aria-current={active ? "page" : undefined}
          aria-expanded={hasChildren ? expanded : undefined}
          onClick={() => {
            props.onScopeChange({ kind: "folder", id: folder.id, title: folder.name })
            if (hasChildren) props.onToggleFolder(folder.id)
          }}
        >
          <FolderOpen aria-hidden="true" weight={active ? "fill" : "regular"} />
          <span>{folder.name}</span>
          <span className="folder-row__count">{unread}</span>
        </button>
        {hasChildren && (
          <button
            className="folder-row__toggle"
            type="button"
            aria-label={expanded ? t("collapseFolder") : t("expandFolder")}
            title={expanded ? t("collapseFolder") : t("expandFolder")}
            aria-expanded={expanded}
            onClick={() => props.onToggleFolder(folder.id)}
          >
            {expanded ? <CaretDown aria-hidden="true" /> : <CaretRight aria-hidden="true" />}
          </button>
        )}
      </div>
    )
  }
  const rootIndicator = dropIndicator?.id === "root" ? dropIndicator.position : null
  return (
    <div
      className={rootIndicator ? "folder-tree folder-tree--drop-target" : "folder-tree"}
      onDragOver={(event) => {
        if (!dragging) return
        const target = event.target as HTMLElement
        if (target.closest(".folder-tree-row") || target.closest(".feed-row--nested")) return
        allowDrop(event)
        setDropIndicator({ id: "root", position: "inside" })
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node)) return
        setDropIndicator(null)
      }}
      onDrop={(event) => {
        const source = dragPayload(event)
        if (!source) return
        event.preventDefault()
        clearDragState()
        if (source.type === "subscription") {
          const item = index.byFeed.get(source.id)
          if (item?.folder_id) props.onMoveFeed(source.id, null)
          return
        }
        const item = index.byID.get(source.id)
        if (item?.parent_id) props.onMoveFolder(source.id, null)
      }}
    >
      {rows.map((row) =>
        row.kind === "folder" ? renderFolder(row) : renderSubscription(row.item, row.depth),
      )}
    </div>
  )
}
