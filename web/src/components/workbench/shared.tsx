import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type ReactNode,
} from "react"

import { useTranslation } from "../../lib/i18n"

import { useCellPopup } from "./useCellPopup"
export { DatePickerCell } from "./DatePickerCell"
export { ColumnHead, WbTableWrap } from "./WorkbenchTable"

// InlineText renders a value that becomes an input on double-click (or Enter
// when focused) and commits on blur/Enter (Escape cancels). It mirrors the
// original dashboard's inline editing without the global event-delegation hack.
export function InlineText(props: {
  value: string
  placeholder: string
  className?: string
  multiline?: boolean
  onCommit: (value: string) => void
}) {
  const { t } = useTranslation()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(props.value)
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null)

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus()
      inputRef.current?.select()
    }
  }, [editing])

  const startEdit = () => {
    setDraft(props.value)
    setEditing(true)
  }
  const commit = () => {
    setEditing(false)
    // Only PATCH when the trimmed draft actually differs from the stored
    // value, so a no-op blur never writes to the server.
    const next = draft.trim()
    if (next !== props.value) props.onCommit(next)
  }

  if (editing) {
    const shared = {
      ref: (node: HTMLTextAreaElement | HTMLInputElement | null) => {
        inputRef.current = node
      },
      className: "wb-inline-input",
      value: draft,
      onChange: (e: { target: { value: string } }) => setDraft(e.target.value),
      onBlur: commit,
      onKeyDown: (e: React.KeyboardEvent) => {
        if (e.key === "Enter" && !props.multiline) {
          e.preventDefault()
          commit()
        }
        if (e.key === "Escape") {
          setDraft(props.value)
          setEditing(false)
        }
      },
    }
    return props.multiline ? <textarea {...shared} rows={4} /> : <input {...shared} type="text" />
  }

  return (
    <span
      className={`wb-editable ${props.className ?? ""}`}
      title={t("editHint")}
      role="button"
      tabIndex={0}
      onDoubleClick={startEdit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault()
          startEdit()
        }
      }}
    >
      {props.value ? props.value : <span className="wb-ph">{props.placeholder}</span>}
    </span>
  )
}

// scrollHeight 只算内容 + padding，不含描边；border-box 下把高度写成它，框子就永远
// 短一圈描边，连空备注都会"差 2px 算溢出"而冒出一根滚动条。
function boxEdges(node: HTMLElement) {
  const style = window.getComputedStyle(node)
  const px = (value: string) => Number.parseFloat(value) || 0
  return {
    paddingInline: px(style.paddingLeft) + px(style.paddingRight),
    borderBlock: px(style.borderTopWidth) + px(style.borderBottomWidth),
  }
}

// NotesCell 是备注列的栏内编辑器：一颗自动长高的 textarea，Enter 提交（走 blur
// 这一条路，避免 keydown 与 blur 各提交一次），Shift+Enter 换行，Escape 放弃草稿。
// 长高走 scrollHeight 套路且不封顶——有多少字就长多高，整段读得完（CSS 侧的解释
// 在 phase3-research.css）。列宽是用户可拖的，宽度一变同样的字数就要多绕几行，所以
// 挂一个只看宽度的 ResizeObserver 去重算高度。jsdom 不算布局，测试只断言提交语义。
export function NotesCell(props: {
  value: string
  ariaLabel: string
  onCommit: (notes: string) => void
}) {
  const { t } = useTranslation()
  const [draft, setDraft] = useState(props.value)
  const [synced, setSynced] = useState(props.value)
  const areaRef = useRef<HTMLTextAreaElement | null>(null)

  // 父级写回（同步/撤销/别处编辑）时草稿跟随存储值：渲染期校正（React 官方
  // "adjusting state when props change" 套路），其余时间不打扰输入。
  if (props.value !== synced) {
    setSynced(props.value)
    setDraft(props.value)
  }

  useEffect(() => {
    const node = areaRef.current
    if (!node) return
    const fit = () => {
      const { paddingInline, borderBlock } = boxEdges(node)
      // 内容盒排不出一个字时不量：窄档把整列收成 0 宽，clientWidth 却仍是 12px 内衬，
      // 而 129 字的备注在这种盒子里绕成 129 行，scrollHeight 量出两千多像素写进内联
      // 高度；等列宽回来时窄档的 max-height:0 压制已经撤走，留下的就是一格两千像素高。
      if (node.clientWidth - paddingInline <= 0) return
      node.style.height = "auto"
      node.style.height = `${node.scrollHeight + borderBlock}px`
    }
    fit()
    // 只认宽度变化：这一格是 overflow:hidden 且不封顶，高度算错就是真的剪掉字；
    // 但高度本身也归 observer 管，一响应高度就会自激一轮，所以先记下再比对。
    let width = node.clientWidth
    const observer = new ResizeObserver(() => {
      if (node.clientWidth === width) return
      width = node.clientWidth
      fit()
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [draft, props.value])

  const commit = () => {
    const next = draft.trim()
    if (next !== props.value) props.onCommit(next)
  }

  return (
    <textarea
      ref={areaRef}
      className="wb-notes-input"
      rows={1}
      value={draft}
      placeholder={t("notesEditHint")}
      aria-label={props.ariaLabel}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault()
          e.currentTarget.blur()
        }
        if (e.key === "Escape") {
          setDraft(props.value)
          e.currentTarget.blur()
        }
      }}
    />
  )
}

// ChipEditor edits a list of strings (authors / keywords) as removable,
// reorderable pills. New chips are typed inline (window.prompt never works in
// the desktop WKWebView shell).
export function ChipEditor(props: {
  label: string
  items: string[]
  addPrompt: string
  onChange: (items: string[]) => void
}) {
  const { t } = useTranslation()
  const dragIndex = useRef<number | null>(null)
  const [adding, setAdding] = useState(false)
  const [chipDraft, setChipDraft] = useState("")

  const submitAdd = () => {
    setAdding(false)
    const value = chipDraft.trim()
    setChipDraft("")
    if (!value) return
    props.onChange([...props.items, value])
  }
  const remove = (index: number) => {
    const next = props.items.slice()
    next.splice(index, 1)
    props.onChange(next)
  }
  const onDrop = (event: DragEvent, targetIndex: number) => {
    event.preventDefault()
    event.stopPropagation()
    const from = dragIndex.current
    dragIndex.current = null
    if (from === null || from === targetIndex) return
    const next = props.items.slice()
    const rect = event.currentTarget.getBoundingClientRect()
    const before = event.clientX < rect.left + rect.width / 2
    const [node] = next.splice(from, 1)
    let to = targetIndex
    if (from < to) to -= 1
    next.splice(before ? to : to + 1, 0, node!)
    props.onChange(next)
  }

  return (
    <div className="wb-chip-editor">
      <span className="wb-chip-label">{props.label}</span>
      <span className="wb-chip-list">
        {props.items.map((item, index) => (
          <span
            key={`${item}-${index}`}
            className="wb-chip"
            draggable
            onDragStart={(e) => {
              dragIndex.current = index
              e.stopPropagation()
              e.dataTransfer.effectAllowed = "move"
            }}
            onDragOver={(e) => {
              e.preventDefault()
              e.stopPropagation()
            }}
            onDrop={(e) => onDrop(e, index)}
          >
            {item}
            <button
              type="button"
              className="wb-chip-del"
              title={t("delete")}
              aria-label={`${t("delete")}: ${item}`}
              onClick={() => remove(index)}
            >
              ✕
            </button>
          </span>
        ))}
        {adding && (
          <input
            className="wb-inline-input"
            autoFocus
            type="text"
            value={chipDraft}
            placeholder={props.addPrompt}
            aria-label={props.addPrompt}
            onChange={(e) => setChipDraft(e.target.value)}
            onBlur={submitAdd}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault()
                submitAdd()
              }
              if (e.key === "Escape") {
                setChipDraft("")
                setAdding(false)
              }
            }}
          />
        )}
      </span>
      <button
        type="button"
        className="wb-chip-add"
        title={t("add")}
        aria-label={t("add")}
        onClick={() => setAdding(true)}
      >
        ＋
      </button>
    </div>
  )
}

// Card is a draggable paper card with reorder support shared across all three
// workbench pages.
export function Card(props: {
  id: string
  onReorder: (fromID: string, toID: string, before: boolean) => void
  children: ReactNode
}) {
  const [dropHint, setDropHint] = useState<"top" | "bottom" | null>(null)
  return (
    <article
      className={`wb-card ${dropHint ? `wb-card--drop-${dropHint}` : ""}`}
      draggable
      onDragStart={(e) => {
        const target = e.target as HTMLElement
        if (target.closest("button, select, input, textarea, .wb-editable, .wb-chip, a")) {
          e.preventDefault()
          return
        }
        e.dataTransfer.effectAllowed = "move"
        e.dataTransfer.setData("text/wb-card", props.id)
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("text/wb-card")) return
        e.preventDefault()
        const rect = e.currentTarget.getBoundingClientRect()
        setDropHint(e.clientY < rect.top + rect.height / 2 ? "top" : "bottom")
      }}
      onDragLeave={() => setDropHint(null)}
      onDrop={(e) => {
        const fromID = e.dataTransfer.getData("text/wb-card")
        setDropHint(null)
        if (!fromID || fromID === props.id) return
        e.preventDefault()
        const rect = e.currentTarget.getBoundingClientRect()
        props.onReorder(fromID, props.id, e.clientY < rect.top + rect.height / 2)
      }}
    >
      {props.children}
    </article>
  )
}

// Row is the table counterpart of Card: same reorder contract, but the drop
// hint renders as a top/bottom edge on the <tr> instead of a card outline.
// style 只给"这一行自己的东西"用（在研页把最高优先级标签的色相挂成
// --wb-row-hue），行内控件的样式仍旧归样式表管。
export function Row(props: {
  id: string
  onReorder: (fromID: string, toID: string, before: boolean) => void
  className?: string
  style?: CSSProperties
  dataPaperID?: string
  children: ReactNode
}) {
  const [dropHint, setDropHint] = useState<"top" | "bottom" | null>(null)
  // dragstart 的 target 永远是 draggable 的那一行本身，所以"从按键上不发起拖拽"
  // 这一层判断在 dragstart 里做不到；改成只有按住把手才给行上 draggable。
  // 否则 WKWebView 会把整行的 mousedown 当成拖拽，吞掉进度按键的点击。
  const [armed, setArmed] = useState(false)
  return (
    <tr
      className={`wb-row ${dropHint ? `wb-row--drop-${dropHint}` : ""} ${props.className ?? ""}`}
      style={props.style}
      data-paper-id={props.dataPaperID}
      draggable={armed}
      onPointerDown={(e) => {
        const target = e.target as HTMLElement
        setArmed(Boolean(target.closest(".wb-drag-handle")))
      }}
      onDragStart={(e) => {
        if (!armed) {
          e.preventDefault()
          return
        }
        e.dataTransfer.effectAllowed = "move"
        e.dataTransfer.setData("text/wb-row", props.id)
      }}
      onDragEnd={() => setArmed(false)}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("text/wb-row")) return
        e.preventDefault()
        const rect = e.currentTarget.getBoundingClientRect()
        setDropHint(e.clientY < rect.top + rect.height / 2 ? "top" : "bottom")
      }}
      onDragLeave={() => setDropHint(null)}
      onDrop={(e) => {
        const fromID = e.dataTransfer.getData("text/wb-row")
        setDropHint(null)
        if (!fromID || fromID === props.id) return
        e.preventDefault()
        const rect = e.currentTarget.getBoundingClientRect()
        props.onReorder(fromID, props.id, e.clientY < rect.top + rect.height / 2)
      }}
    >
      {props.children}
    </tr>
  )
}

export function DragHandle() {
  return (
    <span className="wb-drag-handle" aria-hidden="true">
      ⠿
    </span>
  )
}

export function ExpandToggle(props: { expanded: boolean; onToggle: () => void; label: string }) {
  return (
    <button
      type="button"
      className={`wb-expand ${props.expanded ? "wb-expand--open" : ""}`}
      aria-expanded={props.expanded}
      aria-label={props.label}
      title={props.label}
      onClick={props.onToggle}
    >
      ▸
    </button>
  )
}

export interface MenuOption {
  value: string
  label: string
  dotClass?: string
}

// 自定义下拉：替代原生 <select>，解决系统下拉与表格药丸样式割裂的问题。
// 按钮显示圆点 + 文案 + 箭头，弹层为圆角菜单，选中项带对勾。
// 键盘：按钮上 ↓ 打开；菜单内 ↑↓/Home/End 移动、Enter 确认、Esc 关闭。
export function MenuSelect(props: {
  value: string
  options: MenuOption[]
  onChange: (value: string) => void
  ariaLabel: string
  className?: string
  menuClassName?: string
}) {
  const { open, setOpen, placement, rootRef, buttonRef, popRef } = useCellPopup()
  const [activeIndex, setActiveIndex] = useState(-1)
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([])
  const currentIndex = props.options.findIndex((o) => o.value === props.value)
  const current = props.options[currentIndex]

  const openMenu = (index: number) => {
    setActiveIndex(index >= 0 ? index : Math.max(currentIndex, 0))
    setOpen(true)
  }
  const closeMenu = () => {
    setOpen(false)
    setActiveIndex(-1)
  }

  // preventScroll matters: the menu lives inside the scrolling workbench, and a
  // plain focus() would scroll the page to reveal the option, which reads as the
  // table jumping. Only the popover itself is allowed to scroll.
  useEffect(() => {
    if (!open || activeIndex < 0) return
    const node = optionRefs.current[activeIndex]
    const pop = popRef.current
    if (!node) return
    node.focus({ preventScroll: true })
    if (!pop) return
    if (node.offsetTop < pop.scrollTop) pop.scrollTop = node.offsetTop
    else if (node.offsetTop + node.offsetHeight > pop.scrollTop + pop.clientHeight) {
      pop.scrollTop = node.offsetTop + node.offsetHeight - pop.clientHeight
    }
  }, [open, activeIndex, popRef])

  const commitIndex = (index: number) => {
    const option = props.options[index]
    closeMenu()
    buttonRef.current?.focus({ preventScroll: true })
    if (option && option.value !== props.value) props.onChange(option.value)
  }

  const onMenuKeyDown = (e: React.KeyboardEvent) => {
    const last = props.options.length - 1
    if (e.key === "ArrowDown") {
      e.preventDefault()
      setActiveIndex((i) => (i >= last ? 0 : i + 1))
    } else if (e.key === "ArrowUp") {
      e.preventDefault()
      setActiveIndex((i) => (i <= 0 ? last : i - 1))
    } else if (e.key === "Home") {
      e.preventDefault()
      setActiveIndex(0)
    } else if (e.key === "End") {
      e.preventDefault()
      setActiveIndex(last)
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault()
      if (activeIndex >= 0) commitIndex(activeIndex)
    } else if (e.key === "Escape") {
      e.preventDefault()
      closeMenu()
      buttonRef.current?.focus({ preventScroll: true })
    } else if (e.key === "Tab") {
      closeMenu()
    }
  }

  return (
    <div ref={rootRef} className={`wb-menu ${props.className ?? ""}`}>
      <button
        ref={buttonRef}
        type="button"
        className="wb-menu-btn"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={props.ariaLabel}
        title={props.ariaLabel}
        onClick={() => (open ? setOpen(false) : openMenu(-1))}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !open) {
            e.preventDefault()
            openMenu(-1)
          }
        }}
      >
        {current?.dotClass && <i className={`wb-dot ${current.dotClass}`} aria-hidden="true" />}
        <span className="wb-menu-label">{current?.label ?? props.value}</span>
        <span
          className={`wb-menu-chevron ${open ? "wb-menu-chevron--open" : ""}`}
          aria-hidden="true"
        >
          ▾
        </span>
      </button>
      {open && (
        <div
          ref={popRef}
          role="listbox"
          aria-label={props.ariaLabel}
          className={`wb-menu-pop ${placement.up ? "wb-menu-pop--up" : ""} ${
            placement.right ? "wb-menu-pop--right" : ""
          } ${props.menuClassName ?? ""}`}
          style={placement.maxHeight ? { maxHeight: placement.maxHeight } : undefined}
          onKeyDown={onMenuKeyDown}
        >
          {props.options.map((option, index) => {
            const selected = option.value === props.value
            return (
              <button
                key={option.value || "__all__"}
                ref={(node) => {
                  optionRefs.current[index] = node
                }}
                type="button"
                role="option"
                aria-selected={selected}
                tabIndex={-1}
                className={`wb-menu-item ${selected ? "wb-menu-item--active" : ""} ${index === activeIndex ? "wb-menu-item--focus" : ""}`}
                onClick={() => commitIndex(index)}
                onMouseEnter={() => setActiveIndex(index)}
              >
                {option.dotClass && (
                  <i className={`wb-dot ${option.dotClass}`} aria-hidden="true" />
                )}
                <span className="wb-menu-item-label">{option.label}</span>
                {selected && (
                  <span className="wb-menu-check" aria-hidden="true">
                    ✓
                  </span>
                )}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

// Reuse the view's icon when it has one.
export function EmptyState(props: {
  icon?: ReactNode
  title: string
  hint?: string
  actionLabel?: string
  onAction?: () => void
  actionDisabled?: boolean
}) {
  return (
    <div className="wb-empty-state">
      {props.icon ?? <span className="wb-empty-orb" aria-hidden="true" />}
      <div className="wb-empty-title">{props.title}</div>
      {props.hint && <div className="wb-empty-hint">{props.hint}</div>}
      {props.actionLabel && props.onAction && (
        <button
          type="button"
          className="wb-btn wb-btn--primary wb-empty-action"
          disabled={props.actionDisabled}
          onClick={props.onAction}
        >
          {props.actionLabel}
        </button>
      )}
    </div>
  )
}

/* 状态 / 优先级映射已移至 ./utils，避免组件文件导出非组件函数。 */
