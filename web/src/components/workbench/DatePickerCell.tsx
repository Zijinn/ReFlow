import { useEffect, useMemo, useRef, useState } from "react"

import { useTranslation } from "../../lib/i18n"
import { formatDeadline, parseDeadline } from "./utils"

import { useCellPopup } from "./useCellPopup"

// 月历的日期算术：一律按"当天零点"重建再加减天数，避免夏令时那 23/25 小时的
// 一天把日期算歪（同一套写法见 utils 的 parseDeadline）。
function addDays(date: Date, days: number): Date {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  next.setDate(next.getDate() + days)
  return next
}

// 周一开头的星期序号，与 CalendarPage 的月历同一条起点。
function weekdayIndex(date: Date): number {
  return (date.getDay() + 6) % 7
}

function daysInMonth(year: number, month: number): number {
  return new Date(year, month + 1, 0).getDate()
}

// 浮层里的网格永远是 6 周：1 号前的空位用上月的尾巴补齐，尾行用下月的开头补齐。
// 行数固定，选日期时浮层才不会随月份忽高忽低。
function monthWindow(year: number, month: number): Date[][] {
  const first = new Date(year, month, 1)
  const start = addDays(first, -weekdayIndex(first))
  return Array.from({ length: 6 }, (_, week) =>
    Array.from({ length: 7 }, (_, day) => addDays(start, week * 7 + day)),
  )
}

function dayKey(date: Date): number {
  return date.getFullYear() * 10000 + (date.getMonth() + 1) * 100 + date.getDate()
}

interface DatePickerProps {
  value: string
  placeholder: string
  ariaLabel: string
  onCommit: (value: string) => void
}

// A workbench can contain hundreds of date fields. Create the calendar grid,
// focus targets and locale formatters only for the cell that is open.
export function DatePickerCell(props: DatePickerProps) {
  const popup = useCellPopup()
  const { open, setOpen, rootRef, buttonRef } = popup
  return (
    <div ref={rootRef} className="wb-menu wb-date-cell">
      <button
        ref={buttonRef}
        type="button"
        className="wb-date-btn"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={props.ariaLabel}
        title={props.ariaLabel}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !open) {
            e.preventDefault()
            setOpen(true)
          }
        }}
      >
        <span className="wb-date-value">
          {props.value ? props.value : <span className="wb-ph">{props.placeholder}</span>}
        </span>
        <span
          className={`wb-menu-chevron wb-date-chevron ${open ? "wb-menu-chevron--open" : ""}`}
          aria-hidden="true"
        >
          ▾
        </span>
      </button>

      {open && <DateGrid value={props.value} onCommit={props.onCommit} popup={popup} />}
    </div>
  )
}

function DateGrid(
  props: Pick<DatePickerProps, "value" | "onCommit"> & {
    popup: ReturnType<typeof useCellPopup>
  },
) {
  const { t, locale } = useTranslation()
  const { popRef, placement, buttonRef, setOpen } = props.popup
  const dayRefs = useRef(new Map<number, HTMLButtonElement>())
  const today = new Date()
  const selected = parseDeadline(props.value)
  const [active, setActive] = useState(selected ?? today)
  const [view, setView] = useState(() => ({ year: active.getFullYear(), month: active.getMonth() }))
  const weeks = useMemo(() => monthWindow(view.year, view.month), [view.year, view.month])
  // 箭头从"可见月份里的那一天"起步：翻过月之后 active 可能还留在上个月，这时取
  // 当月同一号数（月底越界就夹到该月末），键盘不会被悄悄扔回原月份。
  const origin =
    active.getFullYear() === view.year && active.getMonth() === view.month
      ? active
      : new Date(
          view.year,
          view.month,
          Math.min(active.getDate(), daysInMonth(view.year, view.month)),
        )

  const intlLocale = locale === "zh-CN" ? "zh-CN" : "en-US"
  const monthTitle = useMemo(
    () =>
      new Intl.DateTimeFormat(intlLocale, { year: "numeric", month: "long" }).format(
        new Date(view.year, view.month, 1),
      ),
    [intlLocale, view],
  )
  const weekdayNames = useMemo(() => {
    const formatter = new Intl.DateTimeFormat(intlLocale, { weekday: "short" })
    // 2024-01-01 是周一，所以这一串跟着网格一起周一开头。
    return Array.from({ length: 7 }, (_, index) => formatter.format(new Date(2024, 0, 1 + index)))
  }, [intlLocale])

  const reveal = (date: Date) => {
    setActive(date)
    setView({ year: date.getFullYear(), month: date.getMonth() })
  }
  // refocus=false：点浮层外关闭时指针已经去了别处，不该把焦点抢回格子。
  const closePicker = (refocus = true) => {
    setOpen(false)
    if (refocus) buttonRef.current?.focus({ preventScroll: true })
  }
  const pick = (date: Date) => {
    const next = formatDeadline(date)
    closePicker()
    // 与 InlineText / MenuSelect 同一条规矩：值没变就不写服务器。
    if (next !== props.value) props.onCommit(next)
  }
  const clear = () => {
    closePicker()
    if (props.value) props.onCommit("")
  }
  // 翻页按钮只动月份：动了 active 就把焦点从按钮拽回顾格。
  const shiftView = (delta: number) => {
    const next = new Date(view.year, view.month + delta, 1)
    setView({ year: next.getFullYear(), month: next.getMonth() })
  }
  const shiftActive = (delta: number) => {
    const target = new Date(view.year, view.month + delta, 1)
    const year = target.getFullYear()
    const month = target.getMonth()
    reveal(new Date(year, month, Math.min(origin.getDate(), daysInMonth(year, month))))
  }

  // preventScroll 是这条交互能不能用的关键：焦点必须留在浮层里，但不能让浏览器
  // 为了露出回顾格把整张表滚走。
  useEffect(() => {
    dayRefs.current.get(dayKey(active))?.focus({ preventScroll: true })
  }, [active])

  const onGridKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault()
      reveal(addDays(origin, -1))
    } else if (e.key === "ArrowRight") {
      e.preventDefault()
      reveal(addDays(origin, 1))
    } else if (e.key === "ArrowUp") {
      e.preventDefault()
      reveal(addDays(origin, -7))
    } else if (e.key === "ArrowDown") {
      e.preventDefault()
      reveal(addDays(origin, 7))
    } else if (e.key === "Home") {
      e.preventDefault()
      reveal(addDays(origin, -weekdayIndex(origin)))
    } else if (e.key === "End") {
      e.preventDefault()
      reveal(addDays(origin, 6 - weekdayIndex(origin)))
    } else if (e.key === "PageUp") {
      e.preventDefault()
      shiftActive(-1)
    } else if (e.key === "PageDown") {
      e.preventDefault()
      shiftActive(1)
    } else if (e.key === "Enter" || e.key === " ") {
      // 原生 button 的 Enter/空格点击在 jsdom 里不会发生，这里显式选中；真实浏览器
      // 里 preventDefault 也把默认激活一起吃掉，只提交一次。
      e.preventDefault()
      pick(origin)
    }
  }

  return (
    <div
      ref={popRef}
      role="dialog"
      aria-label={t("pickDateTitle")}
      className={`wb-menu-pop wb-date-pop ${placement.up ? "wb-menu-pop--up" : ""} ${
        placement.right ? "wb-menu-pop--right" : ""
      }`}
      style={placement.maxHeight ? { maxHeight: placement.maxHeight } : undefined}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault()
          closePicker()
        } else if (e.key === "Tab") {
          // Tab 是"离开这里"，不是"关掉再回原处"。以前这一支和 Escape 合并写了
          // preventDefault + closePicker()，而 closePicker 会把焦点送回触发格，
          // 于是键盘用户在 Tab 之后又被弹回同一枚按钮，永远走不到下一个字段。
          // 不 preventDefault、refocus=false：让浏览器把焦点交给 DOM 里的下一站。
          closePicker(false)
        }
      }}
    >
      <div className="wb-date-head">
        <button
          type="button"
          className="wb-icon-btn"
          aria-label={t("calendarPrevMonth")}
          title={t("calendarPrevMonth")}
          onClick={() => shiftView(-1)}
        >
          ‹
        </button>
        <span className="wb-date-month">{monthTitle}</span>
        <button
          type="button"
          className="wb-icon-btn"
          aria-label={t("calendarNextMonth")}
          title={t("calendarNextMonth")}
          onClick={() => shiftView(1)}
        >
          ›
        </button>
      </div>
      <div className="wb-date-grid" role="grid" onKeyDown={onGridKeyDown}>
        <div className="wb-date-weekdays" role="row">
          {weekdayNames.map((name, index) => (
            <span className="wb-date-weekday" role="columnheader" key={`${name}-${index}`}>
              {name}
            </span>
          ))}
        </div>
        {weeks.map((week) => (
          <div className="wb-date-week" role="row" key={dayKey(week[0]!)}>
            {week.map((date) => {
              const key = dayKey(date)
              const isSelected = selected !== null && dayKey(selected) === key
              return (
                <button
                  type="button"
                  role="gridcell"
                  aria-label={formatDeadline(date)}
                  aria-current={dayKey(today) === key ? "date" : undefined}
                  aria-selected={isSelected}
                  ref={(node) => {
                    if (node) dayRefs.current.set(key, node)
                    else dayRefs.current.delete(key)
                  }}
                  className={`wb-date-day ${
                    date.getMonth() === view.month ? "" : "wb-date-day--other"
                  } ${dayKey(today) === key ? "wb-date-day--today" : ""} ${
                    isSelected ? "wb-date-day--selected" : ""
                  }`.trim()}
                  onClick={() => pick(date)}
                  key={key}
                >
                  {date.getDate()}
                </button>
              )
            })}
          </div>
        ))}
      </div>
      <div className="wb-date-foot">
        <button type="button" className="wb-btn" onClick={() => pick(today)}>
          {t("calendarToday")}
        </button>
        <button type="button" className="wb-btn" onClick={clear}>
          {t("clearDeadline")}
        </button>
      </div>
    </div>
  )
}
