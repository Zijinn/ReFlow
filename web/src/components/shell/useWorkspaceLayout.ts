import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react"

import { useTranslation } from "../../lib/i18n"
import { applyDesign, applyTheme, resolveDesign } from "../../lib/theme"
import { useReaderStore, type PaneLayout } from "../../store/reader"

const DESKTOP_BREAKPOINT = 900
const SIDEBAR_MIN = 210
const SIDEBAR_MAX = 360
const TIMELINE_MIN = 300
const TIMELINE_MAX = 560

type Edge = "sidebar" | "timeline"

function paneLimits(edge: Edge, layout: PaneLayout, available: number) {
  const sidebar = edge === "sidebar"
  const min = sidebar ? SIDEBAR_MIN : TIMELINE_MIN
  const max = sidebar ? SIDEBAR_MAX : TIMELINE_MAX
  const other = sidebar ? layout.timelineWidth : layout.sidebarWidth
  return { min, max: clamp(available - other, min, max) }
}

export function useWorkspaceLayout() {
  const theme = useReaderStore((state) => state.theme)
  const design = useReaderStore((state) => resolveDesign(state.design))
  const accentTheme = useReaderStore((state) => state.accentTheme)
  const canvasTheme = useReaderStore((state) => state.canvasTheme)
  const canvasPhoto = useReaderStore((state) => state.canvasPhoto)
  const canvasPhotoVeil = useReaderStore((state) => state.canvasPhotoVeil)
  const setTheme = useReaderStore((state) => state.setTheme)
  const paneLayout = useReaderStore((state) => state.paneLayout)
  const setPaneLayout = useReaderStore((state) => state.setPaneLayout)
  const aiPanelWidth = useReaderStore((state) => state.aiPanelWidth)
  const setAIPanelWidth = useReaderStore((state) => state.setAIPanelWidth)
  const appView = useReaderStore((state) => state.appView)
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth)
  const shellRef = useRef<HTMLElement>(null)
  const dragStartLayout = useRef<PaneLayout>(paneLayout)
  const dragLayout = useRef<PaneLayout>(paneLayout)
  const { locale, t } = useTranslation()
  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  useEffect(() => {
    applyTheme(theme)
    if (theme !== "system") return
    // "system" is not a one-time read: the resolved value has to keep tracking the
    // OS, because the stylesheet only knows about light and dark.
    const query = window.matchMedia?.("(prefers-color-scheme: dark)")
    if (!query) return
    const update = () => applyTheme("system")
    query.addEventListener("change", update)
    return () => query.removeEventListener("change", update)
  }, [theme])

  useEffect(() => {
    applyDesign({
      design,
      accent: accentTheme,
      canvas: canvasTheme,
      photo: canvasPhoto,
      veil: canvasPhotoVeil,
    })
  }, [design, accentTheme, canvasTheme, canvasPhoto, canvasPhotoVeil])

  useEffect(() => {
    const update = () => setViewportWidth(window.innerWidth)
    window.addEventListener("resize", update)
    return () => window.removeEventListener("resize", update)
  }, [])

  // Only the article pane constrains the sidebar from the right. The workbench
  // column is fluid, so reserving a reader measure there would cap the sidebar
  // against a pane that isn't even rendered.
  const readerMinimum = appView === "reader" ? minimumReaderWidth(viewportWidth) : 0

  // The shell cluster (AI / theme / preferences) has exactly one home per
  // viewport: `.sidebar` is `display: none` at the same 900px the stylesheet
  // switches on, and a hidden copy would still double every accessible name in
  // tests and assistive tech. Pick the surface the pointer can reach.
  const isDesktopShell = viewportWidth > DESKTOP_BREAKPOINT

  const constrainedPaneLayout = useMemo(
    () => constrainPaneLayout(paneLayout, viewportWidth, readerMinimum),
    [paneLayout, viewportWidth, readerMinimum],
  )
  // The constrained layout is display-only: it must never be written back to
  // the persisted store, or temporarily shrinking the window would erase the
  // pane widths the user chose.

  const applyPaneLayout = useCallback((next: PaneLayout) => {
    shellRef.current?.style.setProperty("--sidebar-width", `${next.sidebarWidth}px`)
    shellRef.current?.style.setProperty("--timeline-width", `${next.timelineWidth}px`)
  }, [])
  const startPaneResize = useCallback(() => {
    dragStartLayout.current = constrainedPaneLayout
    dragLayout.current = constrainedPaneLayout
  }, [constrainedPaneLayout])
  const resizePane = useCallback(
    (edge: Edge, delta: number) => {
      const base = dragStartLayout.current
      const { min, max } = paneLimits(edge, base, viewportWidth - readerMinimum)
      const key = edge === "sidebar" ? "sidebarWidth" : "timelineWidth"
      const next = { ...base, [key]: Math.round(clamp(base[key] + delta, min, max)) }
      dragLayout.current = next
      applyPaneLayout(next)
    },
    [applyPaneLayout, viewportWidth, readerMinimum],
  )
  const finishPaneResize = useCallback(() => setPaneLayout(dragLayout.current), [setPaneLayout])
  const divider = (edge: Edge) => ({
    edge,
    ...paneLimits(edge, constrainedPaneLayout, viewportWidth - readerMinimum),
    value:
      edge === "sidebar" ? constrainedPaneLayout.sidebarWidth : constrainedPaneLayout.timelineWidth,
    label: t(edge === "sidebar" ? "resizeSidebar" : "resizeTimeline"),
    onStart: startPaneResize,
    onDelta: (delta: number) => resizePane(edge, delta),
    onEnd: finishPaneResize,
  })
  const shellStyle = {
    "--sidebar-width": `${constrainedPaneLayout.sidebarWidth}px`,
    "--timeline-width": `${constrainedPaneLayout.timelineWidth}px`,
    "--ai-panel-width": `${aiPanelWidth}px`,
  } as CSSProperties

  return {
    theme,
    setTheme,
    aiPanelWidth,
    setAIPanelWidth,
    isDesktopShell,
    shellRef,
    shellStyle,
    divider,
  }
}

function minimumReaderWidth(viewportWidth: number) {
  return viewportWidth <= 1100 ? 360 : 390
}

function constrainPaneLayout(
  layout: PaneLayout,
  viewportWidth: number,
  readerMinimum: number,
): PaneLayout {
  if (viewportWidth <= DESKTOP_BREAKPOINT) return layout
  let sidebarWidth = clamp(layout.sidebarWidth, SIDEBAR_MIN, SIDEBAR_MAX)
  let timelineWidth = clamp(layout.timelineWidth, TIMELINE_MIN, TIMELINE_MAX)
  let overflow = sidebarWidth + timelineWidth + readerMinimum - viewportWidth
  if (overflow > 0) {
    const timelineReduction = Math.min(overflow, timelineWidth - TIMELINE_MIN)
    timelineWidth -= timelineReduction
    overflow -= timelineReduction
  }
  if (overflow > 0) sidebarWidth -= Math.min(overflow, sidebarWidth - SIDEBAR_MIN)
  return { sidebarWidth: Math.round(sidebarWidth), timelineWidth: Math.round(timelineWidth) }
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value))
}
