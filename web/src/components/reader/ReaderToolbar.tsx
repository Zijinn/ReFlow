import {
  ArrowLeft,
  ArrowSquareOut,
  Brain,
  ChatCircle,
  CheckCircle,
  CircleNotch,
  ClockCountdown,
  LinkSimple,
  ListBullets,
  Star,
  Tag as TagIcon,
  TextAa,
  TextAlignLeft,
  Translate,
} from "@phosphor-icons/react"
import { useEffect, useRef, useState } from "react"

import type { AIOperation, Entry } from "../../api/types"
import { useTranslation } from "../../lib/i18n"
import { AIIcon } from "../AIIcon"
import type { ReactNode } from "react"
import type { useArticleAI } from "./useArticleAI"
import type { useArticleAnnotations } from "./useArticleAnnotations"
import type { ReaderPaneProps } from "../ReaderPane"

// Quick AI actions run straight from the toolbar menu; only chat opens the panel.
const aiQuickOperations: Array<{ id: AIOperation; labelKey: string; icon: typeof Brain }> = [
  { id: "summary", labelKey: "summary", icon: TextAlignLeft },
  { id: "translation", labelKey: "translate", icon: Translate },
  { id: "key_points", labelKey: "keyPoints", icon: ListBullets },
  { id: "academic_tags", labelKey: "automaticTags", icon: TagIcon },
]

type ToolActions = Pick<
  ReaderPaneProps,
  | "onBack"
  | "onLinkPaper"
  | "aiOpen"
  | "onToggleAI"
  | "onTagsChange"
  | "tags"
  | "mutationPending"
  | "onStateChange"
  | "readabilityPending"
  | "onFetchReadability"
>
type ToolbarProps = ToolActions & {
  entry: Entry
  ai: Pick<ReturnType<typeof useArticleAI>, "aiBusy" | "startAIOperation">
  notes: Pick<ReturnType<typeof useArticleAnnotations>, "entryAnnotations" | "isFetching">
  appearanceOpen: boolean
  toggleAppearance: () => void
  hasExtraction: boolean
  extracted: boolean
  setExtracted: (value: boolean) => void
  zotero: ReactNode
}
export function ReaderToolbar(props: ToolbarProps) {
  const { t } = useTranslation()
  const { entry, appearanceOpen, notes } = props
  const headline = entry.title || t("untitled")
  return (
    <div className="reader-toolbar">
      <button
        className="icon-button reader-back"
        type="button"
        aria-label={t("backToTimeline")}
        title={t("backToTimeline")}
        onClick={props.onBack}
      >
        <ArrowLeft />
      </button>
      <div className="reader-toolbar__spacer" />
      {props.onLinkPaper && (
        <button
          type="button"
          className="rf-link reader-link-paper"
          title={t("linkPaper")}
          aria-label={t("linkPaper")}
          disabled={notes.isFetching}
          onClick={() =>
            props.onLinkPaper?.({
              id: entry.id,
              title: headline,
              reference: entry.doi || entry.canonical_url || "",
              body: notes.entryAnnotations
                .map((a) => [a.quote, a.note].filter(Boolean).join("\n"))
                .join("\n\n"),
            })
          }
        >
          <LinkSimple aria-hidden="true" />
          <span>{t("linkPaper")}</span>
        </button>
      )}

      <AIMenu ai={props.ai} aiOpen={props.aiOpen} onToggleAI={props.onToggleAI} />
      <button
        className={appearanceOpen ? "icon-button icon-button--active" : "icon-button"}
        type="button"
        aria-label={t("readerAppearance")}
        title={t("readerAppearance")}
        aria-expanded={appearanceOpen}
        onClick={props.toggleAppearance}
      >
        <TextAa />
      </button>

      <TagsMenu {...props} />
      <ExtractionButton {...props} />
      <StateButtons {...props} />
      {props.zotero}
      {entry.canonical_url && (
        <a
          className="icon-button reader-open-source"
          href={entry.canonical_url}
          target="_blank"
          rel="noreferrer"
          aria-label={t("openOriginal")}
          title={t("openOriginal")}
        >
          <ArrowSquareOut />
          <span>{t("openOriginal")}</span>
        </a>
      )}
    </div>
  )
}
function AIMenu(props: Pick<ToolbarProps, "ai" | "aiOpen" | "onToggleAI">) {
  const { aiBusy, startAIOperation } = props.ai
  const { t } = useTranslation()
  const [aiMenuOpen, setAIMenuOpen] = useState(false)
  const aiMenuRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!aiMenuOpen) return
    const closeOnOutsidePress = (event: globalThis.PointerEvent) => {
      if (!aiMenuRef.current?.contains(event.target as Node)) setAIMenuOpen(false)
    }
    document.addEventListener("pointerdown", closeOnOutsidePress)
    return () => document.removeEventListener("pointerdown", closeOnOutsidePress)
  }, [aiMenuOpen])

  return (
    <div className="reader-ai-menu" ref={aiMenuRef}>
      <button
        className={aiMenuOpen || props.aiOpen ? "icon-button icon-button--active" : "icon-button"}
        type="button"
        aria-label={t("aiAssistant")}
        title={t("aiAssistant")}
        aria-haspopup="menu"
        aria-expanded={aiMenuOpen}
        onClick={() => setAIMenuOpen((open) => !open)}
      >
        {aiBusy ? <CircleNotch className="spin" /> : <AIIcon />}
      </button>
      {aiMenuOpen && (
        <div
          className="reader-tag-picker reader-ai-picker"
          role="menu"
          aria-label={t("aiAssistant")}
        >
          {aiQuickOperations.map((operation) => {
            const Icon = operation.icon
            return (
              <button
                className="reader-ai-option"
                type="button"
                role="menuitem"
                key={operation.id}
                disabled={aiBusy}
                onClick={() => {
                  setAIMenuOpen(false)
                  startAIOperation(operation.id)
                }}
              >
                <Icon aria-hidden="true" />
                <span>{t(operation.labelKey)}</span>
              </button>
            )
          })}
          <div className="reader-ai-picker__divider" role="separator" />
          <button
            className="reader-ai-option"
            type="button"
            role="menuitem"
            onClick={() => {
              setAIMenuOpen(false)
              props.onToggleAI?.()
            }}
          >
            <ChatCircle aria-hidden="true" />
            <span>{t("chat")}</span>
          </button>
        </div>
      )}
    </div>
  )
}
function TagsMenu(
  props: Pick<ToolbarProps, "tags" | "entry" | "onTagsChange" | "mutationPending">,
) {
  const { entry } = props
  const { t } = useTranslation()
  const [tagPickerOpen, setTagPickerOpen] = useState(false)

  return (
    <div className="reader-tag-menu">
      <button
        className={entry.tag_ids.length > 0 ? "icon-button icon-button--active" : "icon-button"}
        type="button"
        aria-label={t("editArticleTags")}
        title={t("tagsTitle")}
        aria-expanded={tagPickerOpen}
        disabled={props.tags.length === 0 || props.mutationPending}
        onClick={() => setTagPickerOpen((open) => !open)}
      >
        <TagIcon weight={entry.tag_ids.length > 0 ? "fill" : "regular"} />
      </button>
      {tagPickerOpen && (
        <div className="reader-tag-picker" role="group" aria-label={t("articleTags")}>
          {props.tags.map((tag) => {
            const checked = entry.tag_ids.includes(tag.id)
            return (
              <label key={tag.id}>
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={props.mutationPending}
                  onChange={() =>
                    props.onTagsChange(
                      entry.id,
                      checked
                        ? entry.tag_ids.filter((tagID) => tagID !== tag.id)
                        : [...entry.tag_ids, tag.id],
                    )
                  }
                />
                <span
                  className="organization-swatch"
                  style={tag.color ? { backgroundColor: tag.color } : undefined}
                />
                <span>{tag.name}</span>
              </label>
            )
          })}
        </div>
      )}
    </div>
  )
}

function ExtractionButton({
  entry,
  hasExtraction,
  extracted,
  setExtracted,
  onFetchReadability,
  readabilityPending,
}: Pick<
  ToolbarProps,
  | "entry"
  | "hasExtraction"
  | "extracted"
  | "setExtracted"
  | "onFetchReadability"
  | "readabilityPending"
>) {
  const { t } = useTranslation()
  const label = t(extracted ? "useFeedContent" : hasExtraction ? "useFullText" : "fetchFullText")
  return (
    <button
      type="button"
      className={extracted ? "icon-button icon-button--active" : "icon-button"}
      aria-label={label}
      title={label}
      disabled={readabilityPending || !entry.canonical_url}
      onClick={() => {
        setExtracted(!extracted)
        if (!hasExtraction) onFetchReadability(entry.id)
      }}
    >
      {readabilityPending ? <CircleNotch className="spin" /> : <TextAlignLeft />}
    </button>
  )
}

function StateButtons({
  entry,
  mutationPending,
  onStateChange,
}: Pick<ToolbarProps, "entry" | "mutationPending" | "onStateChange">) {
  const { t } = useTranslation()
  const actions = [
    ["is_starred", Star, "removeStar", "starArticle"],
    ["is_read_later", ClockCountdown, "removeReadLater", "readLater"],
    ["is_read", CheckCircle, "markUnread", "markRead"],
  ] as const
  return (
    <>
      {actions.map(([field, Icon, remove, add]) => {
        const active = entry.state[field]
        const label = t(active ? remove : add)
        const className =
          "icon-button" +
          (field === "is_starred" ? " reader-star" : "") +
          (active && field !== "is_read" ? " icon-button--active" : "")
        return (
          <button
            type="button"
            key={field}
            className={className}
            disabled={mutationPending}
            aria-pressed={field === "is_starred" ? active : undefined}
            aria-label={label}
            title={label}
            onClick={() => onStateChange(entry, { [field]: !active })}
          >
            <Icon weight={active ? "fill" : "regular"} />
          </button>
        )
      })}
    </>
  )
}
