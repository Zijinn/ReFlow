import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react"

import type { Entry } from "../../api/types"
import {
  createEntryAnnotation,
  deleteEntryAnnotation,
  listEntryAnnotations,
} from "../../api/client"
import {
  applyAnnotations,
  serializeSelection,
  type AnnotationStyle,
  type ReaderAnnotation,
  type SerializedSelection,
} from "../../lib/annotations"

interface PendingSelection extends SerializedSelection {
  left: number
  top: number
}

export function useArticleAnnotations(entry: Entry, safeHTML: string) {
  const queryClient = useQueryClient()
  const [pendingSelection, setPendingSelection] = useState<PendingSelection | null>(null)
  const [noteEditorOpen, setNoteEditorOpen] = useState(false)
  const [noteDraft, setNoteDraft] = useState("")
  const contentRef = useRef<HTMLDivElement>(null)
  const annotationsQuery = useQuery({
    queryKey: ["annotations", entry.id],
    queryFn: ({ signal }) => listEntryAnnotations(entry.id, signal),
  })
  const entryAnnotations = useMemo(() => annotationsQuery.data ?? [], [annotationsQuery.data])
  const createAnnotationMutation = useMutation({
    mutationFn: (input: {
      style: AnnotationStyle
      quote: string
      prefix: string
      suffix: string
      note: string
    }) => createEntryAnnotation(entry.id, input),
    onSuccess: (created) => {
      queryClient.setQueryData<ReaderAnnotation[]>(["annotations", entry.id], (current) => [
        ...(current ?? []),
        created,
      ])
      setPendingSelection(null)
      setNoteEditorOpen(false)
      setNoteDraft("")
      window.getSelection()?.removeAllRanges()
    },
  })
  const deleteAnnotationMutation = useMutation({
    mutationFn: (annotationID: string) => deleteEntryAnnotation(entry.id, annotationID),
    onSuccess: (_result, annotationID) => {
      queryClient.setQueryData<ReaderAnnotation[]>(["annotations", entry.id], (current) =>
        (current ?? []).filter((annotation) => annotation.id !== annotationID),
      )
    },
  })
  useEffect(() => {
    if (contentRef.current) applyAnnotations(contentRef.current, entryAnnotations)
  }, [entryAnnotations, safeHTML])
  const captureSelection = useCallback(() => {
    window.setTimeout(() => {
      const root = contentRef.current
      const selection = window.getSelection()
      if (!root || !selection || selection.isCollapsed || selection.rangeCount === 0) {
        setPendingSelection(null)
        return
      }
      const range = selection.getRangeAt(0)
      const serialized = serializeSelection(root, range)
      if (!serialized) {
        setPendingSelection(null)
        return
      }
      const rect =
        typeof range.getBoundingClientRect === "function"
          ? range.getBoundingClientRect()
          : root.getBoundingClientRect()
      setPendingSelection({
        ...serialized,
        left: Math.min(Math.max(rect.left + rect.width / 2, 150), window.innerWidth - 150),
        top: Math.max(62, rect.top - 10),
      })
      setNoteEditorOpen(false)
      setNoteDraft("")
    }, 0)
  }, [])

  const createAnnotation = (style: AnnotationStyle, note = "") => {
    if (!pendingSelection || createAnnotationMutation.isPending) return
    createAnnotationMutation.mutate({
      quote: pendingSelection.quote,
      prefix: pendingSelection.prefix,
      suffix: pendingSelection.suffix,
      style,
      note: note.trim(),
    })
  }

  const saveNote = (event: FormEvent) => {
    event.preventDefault()
    if (noteDraft.trim()) createAnnotation("highlight", noteDraft)
  }

  const scrollToAnnotation = (annotationID: string) => {
    const target = Array.from(
      contentRef.current?.querySelectorAll<HTMLElement>("[data-reflow-annotation]") ?? [],
    ).find((element) => element.dataset.reflowAnnotation === annotationID)
    target?.scrollIntoView({
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
      block: "center",
    })
  }

  return {
    contentRef,
    entryAnnotations,
    scrollToAnnotation,
    captureSelection,
    deleteAnnotation: deleteAnnotationMutation.mutate,
    isFetching: annotationsQuery.isFetching,
    error: createAnnotationMutation.error,
    selection: {
      pendingSelection,
      noteEditorOpen,
      setNoteEditorOpen,
      noteDraft,
      setNoteDraft,
      createAnnotation,
      saveNote,
      pending: createAnnotationMutation.isPending,
    },
  }
}
