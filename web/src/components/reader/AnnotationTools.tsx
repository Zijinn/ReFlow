import { HighlighterCircle, NotePencil, TextUnderline, WaveSine } from "@phosphor-icons/react"

import { type AnnotationStyle } from "../../lib/annotations"
import { useTranslation } from "../../lib/i18n"
import type { useArticleAnnotations } from "./useArticleAnnotations"

const marks = [
  ["highlight", "highlight"],
  ["underline", "underline"],
  ["wavy", "wavyUnderline"],
] as const
export function AnnotationTools({
  pendingSelection,
  noteEditorOpen,
  setNoteEditorOpen,
  noteDraft,
  setNoteDraft,
  createAnnotation,
  saveNote,
  pending,
}: ReturnType<typeof useArticleAnnotations>["selection"]) {
  const { t } = useTranslation()
  if (!pendingSelection) return null
  return (
    <div
      className="reader-selection-tools"
      role="toolbar"
      aria-label={t("annotateSelection")}
      style={{ left: pendingSelection.left, top: pendingSelection.top }}
    >
      {!noteEditorOpen ? (
        <>
          {marks.map(([style, label]) => (
            <button
              key={style}
              type="button"
              aria-label={t(label)}
              title={t(label)}
              disabled={pending}
              onClick={() => createAnnotation(style)}
            >
              <AnnotationStyleIcon style={style} />
            </button>
          ))}
          <button
            type="button"
            aria-label={t("addNote")}
            title={t("addNote")}
            disabled={pending}
            onClick={() => setNoteEditorOpen(true)}
          >
            <NotePencil />
          </button>
        </>
      ) : (
        <form className="reader-selection-note" onSubmit={saveNote}>
          <input
            autoFocus
            value={noteDraft}
            placeholder={t("notePlaceholder")}
            aria-label={t("addNote")}
            disabled={pending}
            onChange={(event) => setNoteDraft(event.target.value)}
          />
          <button type="submit" disabled={!noteDraft.trim() || pending}>
            {t("saveNote")}
          </button>
        </form>
      )}
    </div>
  )
}
export function AnnotationStyleIcon(props: { style: AnnotationStyle }) {
  if (props.style === "underline") return <TextUnderline />
  if (props.style === "wavy") return <WaveSine />
  return <HighlighterCircle weight="fill" />
}
