import {
  ArrowsClockwise,
  Books,
  CheckSquare,
  CircleNotch,
  Plus,
  Sparkle,
  Star,
  WarningCircle,
} from "@phosphor-icons/react"
import { useVirtualizer } from "@tanstack/react-virtual"
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react"

import type { Entry, EntrySourceCount, LibraryScope, Subscription, ViewMode } from "../api/types"
import { localizedScopeTitle, useTranslation, type Locale, type Translator } from "../lib/i18n"
import type { LibraryIndex } from "../lib/folders"
import { HealthButton } from "./SubscriptionHealth"
import { formatRelativeTime, sourceDate } from "../lib/readerDates"
import { needsAttention, primaryStatus, providerLabel } from "../lib/feedHealth"
import { formatAuthors } from "../lib/metadata"

interface TimelinePaneProps {
  onHealth?: () => void
  scope: LibraryScope
  search: string
  onClearSearch: () => void
  sourceCounts?: EntrySourceCount[]
  entries: Entry[]
  index: LibraryIndex
  selectedIndex: number
  viewMode: ViewMode
  isLoading: boolean
  isFetchingNext: boolean
  hasNextPage: boolean
  error: Error | null
  markReadPending: boolean
  markReadDisabled?: boolean
  refreshPending: boolean
  onScopeChange: (scope: LibraryScope) => void
  onSelect: (entryID: string) => void
  onAdd: () => void
  onRetry: () => void
  onLoadMore: () => void
  onMarkAllRead: () => void
  onRefresh: (feedID: string) => void
  onToggleStar: (entry: Entry) => void
}

type FilterState = "all" | "unread" | "starred"

function filtersFor(scope: LibraryScope, onScopeChange: TimelinePaneProps["onScopeChange"]) {
  const localScope =
    scope.kind === "feed" || scope.kind === "folder" || scope.kind === "tag" ? scope : null
  const activeFilter = localScope
    ? (localScope.state ?? "all")
    : scope.kind === "saved"
      ? "starred"
      : scope.kind
  function selectFilter(state: FilterState) {
    if (localScope) {
      onScopeChange({ ...localScope, state: state === "all" ? undefined : state })
      return
    }
    const global: Record<FilterState, LibraryScope> = {
      all: { kind: "all", title: "All feeds" },
      unread: { kind: "unread", title: "Unread" },
      starred: { kind: "saved", title: "Saved" },
    }
    onScopeChange(global[state])
  }
  return { localScope, activeFilter, selectFilter }
}

export function TimelinePane(props: TimelinePaneProps) {
  const { t } = useTranslation()
  const sources = props.index.byFeed
  const currentFeed = props.scope.kind === "feed" ? sources.get(props.scope.id) : undefined
  const filters = filtersFor(props.scope, props.onScopeChange)
  return (
    <section className="timeline" aria-labelledby="timeline-title" data-scope={props.scope.kind}>
      <TimelineHeading {...props} currentFeed={currentFeed} />
      <FilterBar {...props} {...filters} />
      {props.scope.kind === "today" && props.entries.length > 0 && !props.error && (
        <TodayOverview entries={props.entries} sourceCounts={props.sourceCounts} />
      )}
      {props.isLoading ? (
        <TimelineSkeleton />
      ) : props.error ? (
        <div className="pane-state" role="alert">
          <WarningCircle aria-hidden="true" />
          <h2>{t("timelineUnavailable")}</h2>
          <p>{props.error.message}</p>
          <button className="button button--secondary" type="button" onClick={props.onRetry}>
            {t("retry")}
          </button>
        </div>
      ) : props.entries.length === 0 ? (
        <TimelineEmpty {...props} {...filters} />
      ) : (
        <TimelineList
          {...props}
          sources={sources}
          viewMode={currentFeed?.view_mode ?? props.viewMode}
        />
      )}
    </section>
  )
}

type Sources = Map<string, Subscription>
function TimelineHeading(
  props: Pick<
    TimelinePaneProps,
    "scope" | "onHealth" | "index" | "onScopeChange" | "onRefresh" | "refreshPending"
  > & { currentFeed?: Subscription },
) {
  const { t, locale } = useTranslation()
  const { currentFeed } = props
  const selectedFeedID = props.scope.kind === "feed" ? props.scope.id : null
  const heading = currentFeed?.title ?? localizedScopeTitle(props.scope, locale)
  return (
    <header className="pane-header library-page-header">
      <div className="pane-header__titles">
        <h1 id="timeline-title" title={heading}>
          {heading}
        </h1>

        {currentFeed && (
          <FeedContext
            feed={currentFeed}
            sources={props.index.byFeed}
            onHealth={props.onHealth}
            onScopeChange={props.onScopeChange}
          />
        )}
      </div>
      <div className="pane-header__actions">
        {props.onHealth && (
          <HealthButton subscriptions={props.index.subscriptions} onClick={props.onHealth} />
        )}
        {selectedFeedID && (
          <button
            className="icon-button"
            type="button"
            aria-label={t("refreshFeed")}
            title={t("refreshFeed")}
            disabled={props.refreshPending}
            onClick={() => props.onRefresh(selectedFeedID)}
          >
            {props.refreshPending ? <CircleNotch className="spin" /> : <ArrowsClockwise />}
          </button>
        )}
      </div>
    </header>
  )
}

function FeedContext({
  feed,
  sources,
  onHealth,
  onScopeChange,
}: Pick<TimelinePaneProps, "onHealth" | "onScopeChange"> & {
  feed: Subscription
  sources: Sources
}) {
  const { locale, t } = useTranslation()
  const problem = needsAttention(feed)
  const supplement = feed.supplement
  const existing = supplement?.existing_feed_id && sources.get(supplement.existing_feed_id)
  const checked = supplement?.active && !supplement.last_error && supplement.last_success_at
  return (
    <div className="feed-context">
      <span>{t("unreadArticles").replace("{count}", String(feed.unread_count))}</span>
      {existing && problem ? (
        <button
          type="button"
          data-covered="true"
          onClick={() =>
            onScopeChange({ kind: "feed", title: existing.title, id: existing.feed_id })
          }
        >
          {t("openExistingSource")} ↗
        </button>
      ) : problem ? (
        <button
          type="button"
          onClick={onHealth}
          data-covered={Boolean(checked)}
          title={t("subscriptionHealth")}
        >
          {t("primaryFeed")} {primaryStatus(feed, t)}
          {checked &&
            supplement &&
            " · " + providerLabel(supplement.provider, t) + " " + t("supplementChecked")}
        </button>
      ) : (
        feed.latest_published_at && (
          <span>
            {t("latestEntry")} {sourceDate(feed.latest_published_at, locale)}
          </span>
        )
      )}
    </div>
  )
}

function FilterBar(
  props: Pick<
    TimelinePaneProps,
    "entries" | "markReadPending" | "markReadDisabled" | "error" | "onMarkAllRead"
  > &
    ReturnType<typeof filtersFor>,
) {
  const { t } = useTranslation()
  const { activeFilter, selectFilter } = props
  return (
    <div className="timeline-filterbar">
      <div className="timeline-filterbar__scopes" role="group" aria-label={t("articleFilters")}>
        {(["all", "unread", "starred"] as const).map((state) => (
          <button
            key={state}
            className={activeFilter === state ? "filter-chip filter-chip--active" : "filter-chip"}
            type="button"
            aria-pressed={activeFilter === state}
            onClick={() => selectFilter(state)}
          >
            {t(state === "starred" ? "saved" : state)}
          </button>
        ))}
      </div>
      <div className="timeline-filterbar__actions">
        {/* Keep the bulk action outside the mutually exclusive filter group. */}
        <button
          className="button button--quiet timeline-mark-read"
          type="button"
          aria-label={t("markAllRead")}
          title={t("markAllRead")}
          disabled={
            props.entries.length === 0 ||
            props.markReadPending ||
            props.markReadDisabled ||
            Boolean(props.error)
          }
          onClick={props.onMarkAllRead}
        >
          {props.markReadPending ? <CircleNotch className="spin" /> : <CheckSquare />}
          <span>{t("markAllRead")}</span>
        </button>
      </div>
    </div>
  )
}

function TimelineEmpty(
  props: Pick<
    TimelinePaneProps,
    "scope" | "index" | "search" | "onAdd" | "onClearSearch" | "onScopeChange"
  > &
    ReturnType<typeof filtersFor>,
) {
  const { t } = useTranslation()
  const { selectFilter, localScope } = props
  const searching = Boolean(props.search.trim())
  const firstRun =
    !searching &&
    props.index.subscriptions.length === 0 &&
    (props.scope.kind === "today" || props.scope.kind === "all")

  return (
    <div className="timeline__empty">
      {searching ? (
        <>
          <Books aria-hidden="true" weight="duotone" />
          <h2>{t("searchEmpty")}</h2>
          <p>{t("emptySearchHint")}</p>
        </>
      ) : localScope?.state ? (
        <>
          <Books aria-hidden="true" weight="duotone" />
          <h2>{t("emptyLocalFilter")}</h2>
        </>
      ) : firstRun ? (
        <>
          <Books aria-hidden="true" weight="duotone" />
          <h2>{t("readingTrailStarts")}</h2>
          <p>{t("addFeedOrImport")}</p>
        </>
      ) : props.scope.kind === "saved" ? (
        <>
          <Star aria-hidden="true" weight="duotone" />
          <h2>{t("savedEmpty")}</h2>
          <p>{t("savedEmptyHint")}</p>
        </>
      ) : props.scope.kind === "unread" ? (
        <>
          <CheckSquare aria-hidden="true" weight="duotone" />
          <h2>{t("caughtUp")}</h2>
          <p>{t("unreadWillAppear")}</p>
        </>
      ) : (
        <>
          <Books aria-hidden="true" weight="duotone" />
          <h2>{t(props.scope.kind === "today" ? "todayEmpty" : "scopeEmpty")}</h2>
          <p>{t(props.scope.kind === "folder" ? "folderDirectHint" : "feedEmptyHint")}</p>
        </>
      )}
      {searching ? (
        <button className="button button--primary" type="button" onClick={props.onClearSearch}>
          {t("clearArticleSearch")}
        </button>
      ) : localScope?.state ? (
        <button
          className="button button--secondary"
          type="button"
          onClick={() => selectFilter("all")}
        >
          {t("showAllHere")}
        </button>
      ) : firstRun || props.scope.kind === "all" ? (
        <button className="button button--primary" type="button" onClick={props.onAdd}>
          <Plus />
          {t("addFeed")}
        </button>
      ) : (
        <button
          className="button button--primary"
          type="button"
          onClick={() => props.onScopeChange({ kind: "all", title: "All feeds" })}
        >
          {t("browseAll")}
        </button>
      )}
    </div>
  )
}

function TimelineList(
  props: Pick<
    TimelinePaneProps,
    | "scope"
    | "selectedIndex"
    | "entries"
    | "viewMode"
    | "hasNextPage"
    | "isFetchingNext"
    | "onLoadMore"
    | "onSelect"
    | "onToggleStar"
  > & { sources: Sources },
) {
  const { t, locale } = useTranslation()
  const { viewMode } = props
  const scrollRef = useRef<HTMLDivElement>(null)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const refresh = () => setNow(Date.now())
    const timer = window.setInterval(refresh, 60_000)
    window.addEventListener("focus", refresh)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener("focus", refresh)
    }
  }, [])
  const getItemKey = useCallback(
    (index: number) => props.entries[index]?.id ?? index,
    [props.entries],
  )
  const virtualizer = useVirtualizer({
    count: props.entries.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => (viewMode === "compact" ? 64 : 104),
    overscan: 7,
    getItemKey,
  })
  // Keep the selected row in view when j/k (or any other source) moves the
  // selection somewhere off screen.
  useEffect(() => {
    const index = props.selectedIndex
    if (index >= 0) virtualizer.scrollToIndex(index, { align: "auto" })
  }, [props.entries, props.selectedIndex, virtualizer])
  const virtualItems = virtualizer.getVirtualItems()
  const onScroll = () => {
    const element = scrollRef.current
    if (!element || !props.hasNextPage || props.isFetchingNext) return
    if (element.scrollHeight - element.scrollTop - element.clientHeight < 640) props.onLoadMore()
  }

  return (
    <div className="timeline-results">
      <div className="timeline-scroll" ref={scrollRef} onScroll={onScroll}>
        <div className="timeline-list" style={{ height: `${virtualizer.getTotalSize()}px` }}>
          {virtualItems.map((virtualItem) => {
            const entry = props.entries[virtualItem.index]
            if (!entry) return null
            return (
              <div
                className="timeline-list__row"
                data-index={virtualItem.index}
                key={entry.id}
                ref={virtualizer.measureElement}
                style={{ transform: `translateY(${virtualItem.start}px)` }}
              >
                <TimelineEntry
                  entry={entry}
                  selected={virtualItem.index === props.selectedIndex}
                  viewMode={viewMode}
                  feedIconURL={props.sources.get(entry.feed_id)?.icon_url ?? null}
                  showFeedIcon={props.scope.kind !== "feed"}
                  locale={locale}
                  t={t}
                  now={now}
                  onSelect={props.onSelect}
                  onToggleStar={props.onToggleStar}
                />
              </div>
            )
          })}
        </div>
        {props.isFetchingNext && (
          <div className="timeline-loading-more">
            <CircleNotch className="spin" />
            {t("loading")}
          </div>
        )}
      </div>
    </div>
  )
}
const TimelineEntry = memo(function TimelineEntry({
  now,
  entry,
  selected,
  viewMode,
  feedIconURL,
  showFeedIcon,
  locale,
  t,
  onSelect,
  onToggleStar,
}: {
  now: number
  entry: Entry
  selected: boolean
  viewMode: ViewMode
  feedIconURL: string | null
  showFeedIcon: boolean
  locale: Locale
  t: Translator
  onSelect: TimelinePaneProps["onSelect"]
  onToggleStar: TimelinePaneProps["onToggleStar"]
}) {
  const [leadImageFailed, setLeadImageFailed] = useState(false)
  const hasImage = Boolean(entry.lead_image_url) && !leadImageFailed
  const displayAuthors = formatAuthors(entry.author)
  return (
    <article
      className={`timeline-entry timeline-entry--${viewMode}${hasImage ? " timeline-entry--has-image" : ""}${selected ? " timeline-entry--selected" : ""}${entry.state.is_read ? " timeline-entry--read" : ""}`}
    >
      <button
        className="timeline-entry__main"
        type="button"
        aria-current={selected ? "true" : undefined}
        aria-description={entry.state.is_read ? t("articleRead") : t("unread")}
        onClick={() => onSelect(entry.id)}
      >
        <div className="timeline-entry__meta">
          {!entry.state.is_read && <span className="unread-dot" aria-hidden="true" />}
          {selected && <span className="timeline-entry__current">{t("readingNow")}</span>}
          {showFeedIcon ? (
            <span className="timeline-entry__feed" title={entry.feed_title}>
              <TimelineFeedIcon entry={entry} iconURL={feedIconURL} />
              {entry.feed_title}
            </span>
          ) : displayAuthors ? (
            <span className="timeline-entry__byline" title={displayAuthors}>
              {displayAuthors}
            </span>
          ) : (
            <span className="timeline-entry__byline">
              {entry.doi ? "DOI " + entry.doi : entry.feed_title}
            </span>
          )}
          <time dateTime={entry.published_at} title={sourceDate(entry.published_at, locale, true)}>
            {formatRelativeTime(entry.published_at, locale, now)}
          </time>
        </div>
        <h2 title={entry.title}>{entry.title || t("untitled")}</h2>
        {entry.ai_translated_title && (
          <p className="timeline-entry__translation">{entry.ai_translated_title}</p>
        )}
        {(entry.ai_summary || entry.summary) && (
          <p
            className={
              entry.ai_summary
                ? "timeline-entry__summary timeline-entry__summary--ai"
                : "timeline-entry__summary"
            }
          >
            {entry.ai_summary ?? entry.summary}
          </p>
        )}
        {showFeedIcon && displayAuthors && (
          <span className="timeline-entry__author">{displayAuthors}</span>
        )}
        {entry.doi && (
          <span className="timeline-entry__doi" title={entry.doi}>
            DOI
          </span>
        )}
      </button>
      {hasImage && <TimelineEntryImage entry={entry} onFailed={() => setLeadImageFailed(true)} />}
      <button
        className={entry.state.is_starred ? "entry-star entry-star--active" : "entry-star"}
        type="button"
        aria-pressed={entry.state.is_starred}
        aria-label={entry.state.is_starred ? t("removeStar") : t("starArticle")}
        title={entry.state.is_starred ? t("removeStar") : t("starArticle")}
        onClick={() => onToggleStar(entry)}
      >
        <Star weight={entry.state.is_starred ? "fill" : "regular"} />
      </button>
    </article>
  )
})

/**
 * Renders the per-entry lead image. Only mounted when the entry actually has
 * one: journal feeds carry no per-entry images, and falling back to the feed
 * icon here produced a column of identical thumbnails.
 */
function TimelineEntryImage({ entry, onFailed }: { entry: Entry; onFailed: () => void }) {
  return (
    <span className="timeline-entry__image" aria-hidden="true">
      <img
        src={entry.lead_image_url ?? ""}
        alt=""
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={onFailed}
      />
    </span>
  )
}

/** Small source marker shown in the meta line when the scope spans feeds. */
function TimelineFeedIcon({ entry, iconURL }: { entry: Entry; iconURL: string | null }) {
  const [failed, setFailed] = useState(false)
  if (!iconURL || failed) {
    return (
      <span
        className="timeline-entry__feed-icon timeline-entry__feed-icon--letter"
        aria-hidden="true"
      >
        {entry.feed_title.slice(0, 1).toUpperCase()}
      </span>
    )
  }
  return (
    <span className="timeline-entry__feed-icon" aria-hidden="true">
      <img
        src={iconURL}
        alt=""
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
      />
    </span>
  )
}

function TodayOverview({
  entries,
  sourceCounts,
}: {
  entries: Entry[]
  sourceCounts?: EntrySourceCount[]
}) {
  const { t } = useTranslation()
  const sources = useMemo(() => {
    if (sourceCounts) return sourceCounts
    const counts = new Map<string, EntrySourceCount>()
    for (const entry of entries) {
      const source = counts.get(entry.feed_id) ?? {
        feed_id: entry.feed_id,
        title: entry.feed_title,
        total: 0,
        unread: 0,
      }
      source.total++
      if (!entry.state.is_read) source.unread++
      counts.set(entry.feed_id, source)
    }
    return [...counts.values()]
  }, [entries, sourceCounts])
  const { unread, total, topSources } = useMemo(() => {
    let unread = 0,
      total = 0
    const topSources: EntrySourceCount[] = []
    for (const source of sources) {
      unread += source.unread
      total += source.total
      if (source.unread <= 0) continue
      const before = topSources.findIndex((row) => row.unread < source.unread)
      topSources.splice(before < 0 ? topSources.length : before, 0, source)
      if (topSources.length > 5) topSources.pop()
    }
    return { unread, total, topSources }
  }, [sources])
  const peakUnread = topSources[0]?.unread ?? 1
  return (
    <section className="today-overview" aria-label={t("dailySignal")}>
      <div className="daily-signal">
        <div className="daily-signal__heading">
          <span className="daily-signal__icon" aria-hidden="true">
            <Sparkle weight="fill" />
          </span>
          <div>
            <p>{t("dailySignal")}</p>
            <h2>{t("todayBriefing")}</h2>
          </div>
        </div>
        <p className="daily-signal__description">{t("todayBriefingDescription")}</p>
        <dl>
          <div>
            <dt>{t("stories")}</dt>
            <dd>{total}</dd>
          </div>
          <div>
            <dt>{t("sources")}</dt>
            <dd>{sources.length}</dd>
          </div>
          <div>
            <dt>{t("unread")}</dt>
            <dd>{unread}</dd>
          </div>
        </dl>
      </div>
      <div className="source-overview">
        <div className="source-overview__heading">
          <span>
            <i />
            {t("sourceOverview")}
          </span>
          <small>{t("orderedByActivity")}</small>
        </div>
        {topSources.length > 0 ? (
          <div className="source-overview__list">
            {topSources.map((source) => (
              <div className="source-overview__row" key={source.feed_id}>
                <span className="source-overview__mark">
                  {source.title.slice(0, 1).toUpperCase()}
                </span>
                <strong>{source.title}</strong>
                <span className="source-overview__bar">
                  <i style={{ width: `${Math.max(8, (source.unread / peakUnread) * 100)}%` }} />
                </span>
                <small>{source.unread}</small>
              </div>
            ))}
          </div>
        ) : (
          <p className="source-overview__empty">{t("sourceOverviewEmpty")}</p>
        )}
      </div>
    </section>
  )
}

function TimelineSkeleton() {
  const { t } = useTranslation()
  return (
    <div className="timeline-skeleton" aria-label={t("loadingArticles")}>
      {Array.from({ length: 7 }, (_, index) => (
        <div className="skeleton-row" key={index}>
          <span />
          <span />
          <span />
        </div>
      ))}
    </div>
  )
}
