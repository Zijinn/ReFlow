import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react"

import { useTranslation } from "../../lib/i18n"
import { useReaderStore } from "../../store/reader"

// 拖拽步长与侧栏/时间线的 PaneDivider 同档，键盘用户按一次拿到可感知的一跳。
const COLUMN_STEP = 16
// CSS 没给 --wb-col-min 时的兜底下限：再窄就只剩一个汉字宽，等于把列藏了。
const COLUMN_MIN = 64
// 上限是给"把整张表拽到容器外"留的闸；容器内的真实上限由其余各列还能让出的余量算出来。
const COLUMN_MAX = 640

function parsePx(value: string | null | undefined) {
  const px = value ? Number.parseFloat(value) : Number.NaN
  return Number.isFinite(px) ? px : null
}

// ── 列宽上限：把表按回它的卡片里 ──────────────────────────────────────────
// fixed 布局的表听列宽而不听表宽：各列现宽之和一旦大过容器，表就自己变宽。行上的
// 标签色是从行的左缘起画的，表一溢出卡片，那圈边缘就框不住它（早先整行淡染那一版更
// 是直接涂进 .wb-main 的槽里），操作列的删除键也被推到表外。
// 落库的列宽是在"当时"的容器上量出来的（ColumnHead 的 measure() 保证拖的那一下
// 不超出），可容器后来会自己变窄：侧栏一收、AI 面板一开、窗口一拖小。列宽不会
// 跟着让回来，就留下这道溢出。
// WbTableWrap 负责按当前容器给每一列算一个"最多这么宽"的上限，交给 ColumnHead 去
// 接。上限只活在视图层——存储里的列宽一个字都不改，所以容器一放宽，用户拖出来的
// 宽度自动回来，不会被一次暂时的变窄永久吃掉。
const noFit: Record<string, number> = {}

const columnFit = createContext<Record<string, number>>(noFit)

function sameFit(a: Record<string, number>, b: Record<string, number>) {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key])
}

export function WbTableWrap(props: { table: string; children: ReactNode }) {
  const boxRef = useRef<HTMLDivElement | null>(null)
  const [fit, setFit] = useState<Record<string, number>>(noFit)
  // 拖完一列也要重算上限：松手写进存储的那个数可能比容器允许的还宽。
  const widths = useReaderStore((state) => state.workbenchColumnWidths[props.table])
  // 容器宽度变了就重算：observer 负责发信号并在变宽时撤掉上限，"写上限→表变窄→
  // 还超不超"则由下面的 effect 再看一眼才定。
  const [resized, setResized] = useState(0)

  useEffect(() => {
    const box = boxRef.current
    if (!box) return
    let width = box.clientWidth
    const observer = new ResizeObserver(() => {
      if (box.clientWidth === width) return
      // 变宽先撤上限，让每一列回到自己要的宽度，下一轮再按新的余量决定还要不要让。
      // 这一步只能挂在"容器变宽"这个方向上，不能由 effect 里的余量去判断：fixed 布局
      // 的表在列宽之和小于容器时会被浏览器拉开补满（多余空间按比例分给各列），所以
      // 表的现宽永远不小于内容宽，余量那一栏只会读到 0，撤不掉上一轮收窄的上限。
      if (box.clientWidth > width) setFit(noFit)
      width = box.clientWidth
      setResized((tick) => tick + 1)
    })
    observer.observe(box)
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    const box = boxRef.current
    const table = box?.querySelector("table")
    const head = box?.querySelector("thead tr")
    if (!box || !table || !head) return
    const style = getComputedStyle(box)
    const room =
      box.clientWidth - (parsePx(style.paddingLeft) ?? 0) - (parsePx(style.paddingRight) ?? 0)
    // 只有"表比容器宽"才要收：小于等于就放着不管（见上面那条，浏览器会把表拉满到
    // 容器宽，这里量到的负余量没有意义，放宽由 observer 的方向信号负责）。
    const over = table.getBoundingClientRect().width - room
    if (over <= 1) return
    const slack: { key: string; width: number; give: number }[] = []
    let total = 0
    for (const cell of Array.from(head.children)) {
      const key = (cell as HTMLElement).dataset.wbColumn
      if (!key) continue
      const width = cell.getBoundingClientRect().width
      // 收列档写的是 width:0 + padding-inline:0，量回来就是 0；下限取"现宽与自己
      // 下限的较小值"，这样已经被收到 0 的列不会反过来贡献余量。
      const floor = Math.min(
        width,
        parsePx(getComputedStyle(cell).getPropertyValue("--wb-col-min")) ?? COLUMN_MIN,
      )
      const give = Math.max(0, width - floor)
      slack.push({ key, width, give })
      total += give
    }
    if (total <= 0) return
    const ratio = Math.min(1, over / total)
    const next: Record<string, number> = {}
    for (const cell of slack) {
      if (cell.give > 0) next[cell.key] = Math.round(cell.width - cell.give * ratio)
    }
    setFit((current) => (sameFit(current, next) ? current : next))
  }, [fit, resized, widths])

  return (
    <div className="wb-table-wrap" ref={boxRef}>
      <columnFit.Provider value={fit}>{props.children}</columnFit.Provider>
    </div>
  )
}

// ColumnHead 是三张论文表唯一的可拖表头格。
//
// 宽度写成 `--wb-col-w` 这个自定义属性、由 styles.css 的
// `width: var(--wb-col-w, 默认)` 去读，而不是直接内联 width：收列的容器档
// （`.wb-table .wb-col-note { width: 0 }`）特异度只有 (0,2,0)，顶不开内联样式。
// 直接内联会让侧栏一开、窄档收不动列，表格横向溢出。
export function ColumnHead(props: {
  table: string
  column: string
  className: string
  children: ReactNode
}) {
  const { t } = useTranslation()
  const stored = useReaderStore((state) => state.workbenchColumnWidths[props.table]?.[props.column])
  // 容器给这一列的上限（见 WbTableWrap）。拖拽中的 live 不接它：measure() 已经按
  // 当时的现宽和余量算过闸，再套一层会让手刚拖出去就被弹回来。
  const cap = useContext(columnFit)[props.column]
  const setWidth = useReaderStore((state) => state.setWorkbenchColumnWidth)
  const clearWidth = useReaderStore((state) => state.clearWorkbenchColumnWidth)
  // live 只在拖拽期间有值：它让这一格自己重渲染，指针移动不惊动整张表。
  const [live, setLive] = useState<number | null>(null)
  const cellRef = useRef<HTMLTableCellElement | null>(null)
  const drag = useRef<{
    x: number
    from: number
    min: number
    max: number
    last: number | null
  } | null>(null)

  // 列宽下限读 CSS 的 --wb-col-min：那些数字本来就按格子里的控件实测出来的
  // （药丸 108、阶段轨 116、操作列的按钮串 122），写在样式表里才不会和默认宽度各说各话。
  // 往宽能拖多少，看的是同一张表里其余内容列各自还能让出多少（现宽 − 自己的下限）：
  // 表是 width:100% 的 fixed 布局，各列下限之和永远塞得下容器，所以这条上限同时保证
  // 拖不出横向滚动条——滚动条会把格子里的弹层菜单裁掉。
  // 标题列是这张表唯一的 width:auto 列（它吸收整张表的余量），所以只要它没被拖过，
  // 看到的都是标题在让位；一旦标题也落下确定宽度，余量就按各列现宽比例摊开。
  const measure = () => {
    const cell = cellRef.current
    const from = cell?.getBoundingClientRect().width ?? 0
    // 往窄只能收到本列控件自己的实测下限（Math.min 兜住"当前已经比下限窄"的情形：
    // 窗口收窄后下限可能大于现宽，这时不该被一把顶宽）。
    const declared = cell ? getComputedStyle(cell).getPropertyValue("--wb-col-min") : null
    const min = Math.min(from, parsePx(declared) ?? COLUMN_MIN)
    let slack = 0
    const row = cell?.closest("tr")
    for (const th of Array.from(row?.children ?? [])) {
      if (th === cell || th.classList.contains("wb-col-grip")) continue
      const width = th.getBoundingClientRect().width
      const floor = parsePx(getComputedStyle(th).getPropertyValue("--wb-col-min")) ?? COLUMN_MIN
      slack += Math.max(0, width - floor)
    }
    // 标题没被拖过时它的现宽就是吸收完余量的结果，可以远大于 COLUMN_MAX；闸不能
    // 低于现宽，否则第一下拖拽就把一列 900px 的标题拽回 640。
    return { from, min, max: Math.min(Math.max(COLUMN_MAX, from), from + slack) }
  }

  const clamp = (value: number, bounds: { min: number; max: number }) =>
    Math.round(Math.min(bounds.max, Math.max(bounds.min, value)))

  const begin = (event: React.PointerEvent<HTMLButtonElement>) => {
    event.preventDefault()
    const { from, min, max } = measure()
    drag.current = { x: event.clientX, from, min, max, last: null }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const move = (event: React.PointerEvent<HTMLButtonElement>) => {
    const session = drag.current
    if (!session) return
    const next = clamp(session.from + (event.clientX - session.x), session)
    // last 记在 ref 上：松手那一下要写的值不能依赖"最后一次 render 有没有跑完"。
    session.last = next
    setLive(next)
  }
  const end = (event: React.PointerEvent<HTMLButtonElement>) => {
    const session = drag.current
    if (!session) return
    drag.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    if (session.last !== null) setWidth(props.table, props.column, session.last)
    setLive(null)
  }
  const nudge = (event: React.KeyboardEvent<HTMLButtonElement>, direction: number) => {
    event.preventDefault()
    const { from, min, max } = measure()
    setWidth(props.table, props.column, clamp(from + direction * COLUMN_STEP, { min, max }))
  }
  const width = live ?? (cap === undefined ? stored : Math.min(stored ?? cap, cap))
  // 表头格的可见文字同时写进 aria-label：columnheader 的默认命名方式是"由内容算"，
  // 把手那颗按钮的名字会被拼进去，读屏每读到一格就念一遍"拖动调整列宽…"。
  // 显式 label 把它钉回列名本身，把手自己的名字留在按钮上。
  const name = typeof props.children === "string" ? props.children : null
  const label = name ? `${t("resizeColumn")}: ${name}` : t("resizeColumn")

  return (
    <th
      ref={cellRef}
      className={props.className}
      data-wb-column={props.column}
      aria-label={name ?? undefined}
      style={width ? ({ "--wb-col-w": `${width}px` } as CSSProperties) : undefined}
    >
      {props.children}
      <button
        type="button"
        className={`wb-col-resizer ${live !== null ? "wb-col-resizer--active" : ""}`}
        role="separator"
        aria-orientation="vertical"
        aria-label={label}
        title={label}
        aria-valuemin={COLUMN_MIN}
        aria-valuemax={COLUMN_MAX}
        aria-valuenow={width}
        onPointerDown={begin}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
        onKeyDown={(event) => {
          if (event.key === "ArrowRight") nudge(event, 1)
          else if (event.key === "ArrowLeft") nudge(event, -1)
        }}
        onDoubleClick={() => clearWidth(props.table, props.column)}
      />
    </th>
  )
}
