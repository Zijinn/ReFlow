import {
  ArrowCounterClockwise,
  Check,
  CircleNotch,
  Trash,
  UploadSimple,
} from "@phosphor-icons/react"
import { type KeyboardEvent, useRef, useState } from "react"

import type { ViewMode } from "../../api/types"
import { useTranslation } from "../../lib/i18n"
import { canvasPhotoVeilMax, canvasPhotoVeilMin, canvasPhotoVeilSafe } from "../../lib/canvas"
import { CanvasPhotoError, readCanvasPhoto } from "../../lib/canvas-photo"
import { designs, resolveDesign } from "../../lib/theme"
import { displayShortcut, keyboardChord } from "../../lib/shortcuts"
import {
  defaultShortcuts,
  type AccentTheme,
  type CanvasTheme,
  type ShortcutAction,
  type ThemeMode,
  useReaderStore,
} from "../../store/reader"

const viewModes: Array<{ value: ViewMode; labelKey: string }> = [
  { value: "compact", labelKey: "compact" },
  { value: "standard", labelKey: "standard" },
  { value: "card", labelKey: "cards" },
  { value: "magazine", labelKey: "magazine" },
  { value: "image", labelKey: "images" },
]

// 顺序就是偏好面板里的顺序；色卡上的那束渐变由 styles.css 的 data-canvas 一节负责，
// 这里只登记"有哪几档、各叫什么"。
const canvasTiers: Array<{ value: CanvasTheme; labelKey: string }> = [
  { value: "aurora", labelKey: "canvasAurora" },
  { value: "meadow", labelKey: "canvasMeadow" },
  { value: "orchid", labelKey: "canvasOrchid" },
  { value: "slate", labelKey: "canvasSlate" },
]

const shortcutLabelKeys: Record<ShortcutAction, string> = {
  palette: "commandPaletteShortcut",
  search: "search",
  next: "nextArticle",
  previous: "previousArticle",
  toggleStar: "toggleStar",
  toggleRead: "toggleRead",
}

interface InterfaceProps {
  theme: ThemeMode
  conflict: string
  setConflict: (message: string) => void
}
export function InterfaceSettings({ theme, conflict, setConflict }: InterfaceProps) {
  const { t, locale } = useTranslation()
  const viewMode = useReaderStore((state) => state.viewMode)
  const setViewMode = useReaderStore((state) => state.setViewMode)
  const setLocale = useReaderStore((state) => state.setLocale)
  const setTheme = useReaderStore((state) => state.setTheme)
  const design = useReaderStore((state) => resolveDesign(state.design))
  const setDesign = useReaderStore((state) => state.setDesign)
  const accentTheme = useReaderStore((state) => state.accentTheme)
  const setAccentTheme = useReaderStore((state) => state.setAccentTheme)
  const shortcuts = useReaderStore((state) => state.shortcuts)
  const setShortcut = useReaderStore((state) => state.setShortcut)
  const resetShortcuts = useReaderStore((state) => state.resetShortcuts)
  const captureShortcut = (action: ShortcutAction, event: KeyboardEvent<HTMLButtonElement>) => {
    event.preventDefault()
    event.stopPropagation()
    const chord = keyboardChord(event)
    // Bare Escape stays reserved for dismissing dialogs.
    if (!chord || ["mod", "alt", "shift", "escape"].includes(chord)) return
    const duplicate = (Object.entries(shortcuts) as Array<[ShortcutAction, string]>).find(
      ([candidate, value]) => candidate !== action && value === chord,
    )
    if (duplicate) {
      setConflict(
        `${displayShortcut(chord)} ${t("alreadyAssigned")} ${t(shortcutLabelKeys[duplicate[0]])}${locale === "zh-CN" ? "。" : "."}`,
      )
      return
    }
    setConflict("")
    setShortcut(action, chord)
  }

  return (
    <>
      <section className="preference-section preference-section--row">
        <div>
          <h2>{t("language")}</h2>
          <p>{t("languageDescription")}</p>
        </div>
        <select
          className="select-input preference-language"
          aria-label={t("language")}
          value={locale}
          onChange={(event) => setLocale(event.target.value as "zh-CN" | "en-US")}
        >
          <option value="zh-CN">{t("chinese")}</option>
          <option value="en-US">{t("english")}</option>
        </select>
      </section>
      <section className="preference-section preference-section--row">
        <div>
          <h2>{t("theme")}</h2>
          <p>{t("themeDescription")}</p>
        </div>
        <select
          className="select-input preference-language"
          aria-label={t("theme")}
          value={theme}
          onChange={(event) => setTheme(event.target.value as ThemeMode)}
        >
          <option value="system">{t("themeSystem")}</option>
          <option value="light">{t("themeLight")}</option>
          <option value="dark">{t("themeDark")}</option>
        </select>
      </section>
      <section className="preference-section">
        <h2>{t("designTitle")}</h2>
        <p>{t("designHint")}</p>
        <div className="design-grid" role="group" aria-label={t("designTitle")}>
          {designs.map((value) => (
            <button
              type="button"
              key={value}
              aria-pressed={design === value}
              onClick={() => setDesign(value)}
            >
              <span className="design-preview" data-design={value} aria-hidden="true" />
              <span>{t(`design_${value}`)}</span>
              {design === value && <Check size={16} weight="bold" aria-hidden="true" />}
            </button>
          ))}
        </div>
      </section>
      <div hidden={design !== "classic"}>
        <section className="preference-section preference-section--row">
          <div>
            <h2>{t("accentTheme")}</h2>
            <p>{t("accentThemeDescription")}</p>
          </div>
          <select
            className="select-input preference-language"
            aria-label={t("accentTheme")}
            value={accentTheme}
            onChange={(event) => setAccentTheme(event.target.value as AccentTheme)}
          >
            <option value="academic-blue">{t("themeAcademicBlue")}</option>
            <option value="graphite">{t("themeGraphite")}</option>
            <option value="forest">{t("themeForest")}</option>
            <option value="wine">{t("themeWine")}</option>
            <option value="indigo">{t("themeIndigo")}</option>
            <option value="warm-paper">{t("themeWarmPaper")}</option>
          </select>
        </section>

        <CanvasSettings />
      </div>
      <section className="preference-section">
        <h2>{t("timelineView")}</h2>
        <div className="segmented-control" role="group" aria-label={t("timelineView")}>
          {viewModes.map((mode) => (
            <button
              className={
                viewMode === mode.value
                  ? "segmented-control__item segmented-control__item--active"
                  : "segmented-control__item"
              }
              type="button"
              key={mode.value}
              onClick={() => setViewMode(mode.value)}
            >
              {t(mode.labelKey)}
            </button>
          ))}
        </div>
      </section>
      <section className="preference-section">
        <div className="preference-heading">
          <h2>{t("keyboard")}</h2>
          <button
            className="button button--quiet"
            type="button"
            onClick={() => {
              resetShortcuts()
              setConflict("")
            }}
          >
            <ArrowCounterClockwise />
            {t("reset")}
          </button>
        </div>
        <div className="shortcut-list">
          {(Object.keys(defaultShortcuts) as ShortcutAction[]).map((action) => (
            <div className="shortcut-row" key={action}>
              <span>{t(shortcutLabelKeys[action])}</span>
              <button
                className="shortcut-key"
                type="button"
                title={t("shortcutHint")}
                onKeyDown={(event) => captureShortcut(action, event)}
              >
                {displayShortcut(shortcuts[action])}
              </button>
            </div>
          ))}
        </div>
        {conflict && (
          <p className="form-error" role="alert">
            {conflict}
          </p>
        )}
      </section>
    </>
  )
}

function CanvasSettings() {
  const { t } = useTranslation()
  const canvasTheme = useReaderStore((state) => state.canvasTheme)
  const setCanvasTheme = useReaderStore((state) => state.setCanvasTheme)
  const canvasPhoto = useReaderStore((state) => state.canvasPhoto)
  const setCanvasPhoto = useReaderStore((state) => state.setCanvasPhoto)
  const canvasPhotoVeil = useReaderStore((state) => state.canvasPhotoVeil)
  const setCanvasPhotoVeil = useReaderStore((state) => state.setCanvasPhotoVeil)
  const [canvasPhotoPending, setCanvasPhotoPending] = useState(false)
  const [canvasPhotoError, setCanvasPhotoError] = useState("")
  const canvasPhotoInput = useRef<HTMLInputElement>(null)
  // 背景图不进后端：httpapi 没有二进制路由，导入时压成 data URL 存本地（见
  // lib/canvas-photo）。解码是异步的，所以这里要有 pending 态；失败就在面板里就地
  // 说一句，沿用快捷键冲突那条 .form-error，不另开 toast。
  // 同一张图重选也要清空 input.value，否则浏览器认为文件没变，onChange 不再触发。
  const selectCanvasPhoto = async (file?: File) => {
    if (!file) return
    setCanvasPhotoPending(true)
    setCanvasPhotoError("")
    try {
      setCanvasPhoto(await readCanvasPhoto(file))
    } catch (error) {
      setCanvasPhotoError(
        error instanceof CanvasPhotoError && error.code === "too-large"
          ? t("canvasPhotoTooLarge")
          : t("canvasPhotoFailed"),
      )
    } finally {
      setCanvasPhotoPending(false)
      if (canvasPhotoInput.current) canvasPhotoInput.current.value = ""
    }
  }

  return (
    <>
      <section className="preference-section">
        <h2>{t("canvasTheme")}</h2>
        <p>{t("canvasThemeDescription")}</p>
        {/* 单选一组色卡。这里用 role="group" + aria-pressed 而不是
      role="radiogroup"：面板里同类的"多选一"（视图模式、蒙板强度）
      都是这个写法，radiogroup 还要接管方向键才合规。 */}
        <div className="canvas-theme-grid" role="group" aria-label={t("canvasTheme")}>
          {canvasTiers.map((tier) => (
            <button
              className={`canvas-theme-card canvas-theme-card--${tier.value}`}
              type="button"
              key={tier.value}
              aria-pressed={canvasTheme === tier.value}
              onClick={() => setCanvasTheme(tier.value)}
            >
              <span className="canvas-theme-card__wash" aria-hidden="true" />
              <span className="canvas-theme-card__label">{t(tier.labelKey)}</span>
            </button>
          ))}
        </div>
      </section>
      <section className="preference-section">
        <h2>{t("canvasPhoto")}</h2>
        <p>{t("canvasPhotoDescription")}</p>
        <div className="canvas-photo-row">
          {/* 缩略图不写行内样式：applyCanvas 把 url() 挂在 <html> 的
        --canvas-photo-src 上，这一格继承过来就是当前图。 */}
          <span
            className={
              canvasPhoto
                ? "canvas-photo-preview"
                : "canvas-photo-preview canvas-photo-preview--empty"
            }
            aria-hidden="true"
          />
          <div className="button-group">
            <input
              ref={canvasPhotoInput}
              className="sr-only"
              type="file"
              accept="image/*"
              onChange={(event) => {
                void selectCanvasPhoto(event.target.files?.[0])
              }}
            />
            <button
              className="button button--secondary"
              type="button"
              disabled={canvasPhotoPending}
              onClick={() => canvasPhotoInput.current?.click()}
            >
              {canvasPhotoPending ? <CircleNotch className="spin" /> : <UploadSimple />}
              {t("canvasPhotoChoose")}
            </button>
            {canvasPhoto && (
              <button
                className="button button--secondary"
                type="button"
                onClick={() => setCanvasPhoto("")}
              >
                <Trash />
                {t("canvasPhotoRemove")}
              </button>
            )}
          </div>
        </div>
        {canvasPhotoError && (
          <p className="form-error" role="alert">
            {canvasPhotoError}
          </p>
        )}
      </section>
      {canvasPhoto && (
        <section className="preference-section">
          <div className="preference-heading">
            <h2>{t("canvasPhotoVeil")}</h2>
            <output className="range-output" htmlFor="canvas-photo-veil">
              {canvasPhotoVeil}%
            </output>
          </div>
          <p>{t("canvasPhotoVeilDescription")}</p>
          {/* 连续拉轴，不再是三档：用户要的是"这一档还是糊"，那只有
        中间值能满足。步进 1，落到整数百分比才好读。 */}
          <input
            className="range-input canvas-veil-input"
            id="canvas-photo-veil"
            type="range"
            min={canvasPhotoVeilMin}
            max={canvasPhotoVeilMax}
            step={1}
            value={canvasPhotoVeil}
            onChange={(event) => setCanvasPhotoVeil(Number(event.target.value))}
          />
          <div className="canvas-veil-scale" aria-hidden="true">
            <span>{t("canvasPhotoVeilImageEnd")}</span>
            <span>{t("canvasPhotoVeilTextEnd")}</span>
          </div>
          {/* 地板降到拉轴下限后，低于安全值不再被 CSS 的 max() 偷偷顶
        回去，代价必须由这一行明说。不加 role="alert"：拖动时它反复
        出现/消失，读屏会被刷屏。 */}
          {canvasPhotoVeil < canvasPhotoVeilSafe && (
            <p className="canvas-veil-hint canvas-veil-hint--low">
              {t("canvasPhotoVeilLowWarning")}
            </p>
          )}
        </section>
      )}
    </>
  )
}
