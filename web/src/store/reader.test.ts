import { describe, expect, it } from "vitest"

import {
  canvasPhotoVeilMax,
  canvasPhotoVeilMin,
  canvasPhotoVeilSafe,
  defaultCanvasPhotoVeil,
} from "../lib/canvas"
import { useReaderStore } from "./reader"

describe("accentTheme", () => {
  it("defaults to academic-blue", () => {
    expect(useReaderStore.getState().accentTheme).toBe("academic-blue")
  })

  it("updates when setAccentTheme is called", () => {
    useReaderStore.getState().setAccentTheme("forest")
    expect(useReaderStore.getState().accentTheme).toBe("forest")
    useReaderStore.getState().setAccentTheme("academic-blue")
    expect(useReaderStore.getState().accentTheme).toBe("academic-blue")
  })

  it("is included in the persisted partialize output", () => {
    useReaderStore.getState().setAccentTheme("wine")
    const partialize = useReaderStore.persist.getOptions().partialize
    expect(partialize).toBeTypeOf("function")
    const persisted = partialize?.(useReaderStore.getState()) as unknown as Record<string, unknown>
    expect(persisted).toHaveProperty("accentTheme", "wine")
    useReaderStore.getState().setAccentTheme("academic-blue")
  })
})

describe("canvas preferences", () => {
  it("defaults to the aurora gradient with no photo", () => {
    expect(useReaderStore.getState().canvasTheme).toBe("aurora")
    expect(useReaderStore.getState().canvasPhoto).toBe("")
    // 默认档必须落在拉轴区间里，而且不能落在"低于安全线"的那一段：面板一打开就该是
    // 一个不需要警告的起点。
    const veil = useReaderStore.getState().canvasPhotoVeil
    expect(veil).toBeGreaterThanOrEqual(canvasPhotoVeilMin)
    expect(veil).toBeLessThanOrEqual(canvasPhotoVeilMax)
    expect(veil).toBeGreaterThanOrEqual(canvasPhotoVeilSafe)
  })

  it("is included in the persisted partialize output", () => {
    useReaderStore.getState().setCanvasTheme("orchid")
    useReaderStore.getState().setCanvasPhoto("data:image/jpeg;base64,AAAA")
    useReaderStore.getState().setCanvasPhotoVeil(canvasPhotoVeilMax)
    const partialize = useReaderStore.persist.getOptions().partialize
    expect(partialize).toBeTypeOf("function")
    const persisted = partialize?.(useReaderStore.getState()) as unknown as Record<string, unknown>
    expect(persisted).toMatchObject({
      canvasTheme: "orchid",
      canvasPhoto: "data:image/jpeg;base64,AAAA",
      canvasPhotoVeil: canvasPhotoVeilMax,
    })
    useReaderStore.getState().setCanvasTheme("aurora")
    useReaderStore.getState().setCanvasPhoto("")
    useReaderStore.getState().setCanvasPhotoVeil(defaultCanvasPhotoVeil)
  })

  // 拉轴是连续值，区间外的输入（手改 localStorage、旧版本的档位）都得在进 CSS 之前收住。
  // 下限放开到 0：比它小的仍然收回 0，但 0 本身是可达的合法档。
  it("clamps the veil to the slider range", () => {
    useReaderStore.getState().setCanvasPhotoVeil(canvasPhotoVeilMin - 20)
    expect(useReaderStore.getState().canvasPhotoVeil).toBe(canvasPhotoVeilMin)
    useReaderStore.getState().setCanvasPhotoVeil(canvasPhotoVeilMax + 20)
    expect(useReaderStore.getState().canvasPhotoVeil).toBe(canvasPhotoVeilMax)
    useReaderStore.getState().setCanvasPhotoVeil(0)
    expect(useReaderStore.getState().canvasPhotoVeil).toBe(0)
    useReaderStore.getState().setCanvasPhotoVeil(defaultCanvasPhotoVeil)
    expect(useReaderStore.getState().canvasPhotoVeil).toBe(defaultCanvasPhotoVeil)
  })
})

describe("workbench column widths", () => {
  const restore = useReaderStore.getState().workbenchColumnWidths

  it("keeps one entry per dragged column, per table", () => {
    const { setWorkbenchColumnWidth, clearWorkbenchColumnWidth } = useReaderStore.getState()
    setWorkbenchColumnWidth("submitted", "notes", 240)
    setWorkbenchColumnWidth("submitted", "date", 120)
    setWorkbenchColumnWidth("research", "stage", 200)
    expect(useReaderStore.getState().workbenchColumnWidths).toEqual({
      submitted: { notes: 240, date: 120 },
      research: { stage: 200 },
    })
    clearWorkbenchColumnWidth("submitted", "notes")
    expect(useReaderStore.getState().workbenchColumnWidths.submitted).toEqual({ date: 120 })
    // 没拖过的列不落键，CSS 那侧的 width: var(--wb-col-w, 默认) 才退得回默认宽度。
    const untouched = useReaderStore.getState().workbenchColumnWidths
    clearWorkbenchColumnWidth("published", "doi")
    expect(useReaderStore.getState().workbenchColumnWidths).toBe(untouched)
    useReaderStore.setState({ workbenchColumnWidths: restore })
  })

  it("is included in the persisted partialize output", () => {
    useReaderStore.getState().setWorkbenchColumnWidth("published", "doi", 260)
    const partialize = useReaderStore.persist.getOptions().partialize
    const persisted = partialize?.(useReaderStore.getState()) as unknown as Record<string, unknown>
    expect(persisted).toMatchObject({ workbenchColumnWidths: { published: { doi: 260 } } })
    useReaderStore.setState({ workbenchColumnWidths: restore })
  })
})

describe("reader preferences from earlier versions", () => {
  it("opens the dashboard even when legacy reader preferences omit workbench fields", async () => {
    const { migrate, merge } = useReaderStore.persist.getOptions()
    const current = useReaderStore.getInitialState()
    const saved = await migrate!({ locale: "en-US", theme: "dark" }, 0)
    const result = merge!(saved, current)
    expect(result).toMatchObject({
      locale: "en-US",
      theme: "dark",
      sidebarDensity: "comfortable",
      workbenchModule: "research",
      workbenchTab: "dashboard",
      taskView: "quick",
      expandedWorkbenchModules: { research: true, calendar: false, tasks: false },
    })
  })

  it("replaces unknown routes, retains valid tabs and merges partially saved navigation", () => {
    const { merge } = useReaderStore.persist.getOptions()
    const current = useReaderStore.getInitialState()
    const invalid = merge!(
      { workbenchModule: "absent", workbenchTab: "calendar", taskView: "bad" },
      current,
    )
    expect(invalid).toMatchObject({
      workbenchModule: "research",
      workbenchTab: "dashboard",
      taskView: "quick",
    })
    const partial = merge!(
      {
        workbenchModule: "calendar",
        workbenchTab: "submitted",
        taskView: "long",
        expandedWorkbenchModules: { tasks: true },
      },
      current,
    )
    expect(partial).toMatchObject({
      workbenchModule: "calendar",
      workbenchTab: "submitted",
      taskView: "long",
      expandedWorkbenchModules: { calendar: false, tasks: true, research: true },
    })
  })
})
