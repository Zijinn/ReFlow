import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowDown, ArrowUp, CircleNotch, Plus, Trash } from "@phosphor-icons/react"
import { type DragEvent, useEffect, useMemo, useRef, useState } from "react"

import type { ResearchTag } from "../../api/types"
import { type Translator } from "../../lib/i18n"
import {
  APIError,
  createResearchTag,
  deleteResearchTag,
  listResearchTags,
  reorderResearchTags,
  updateResearchTag,
} from "../../api/client"
import { reorderList, TAG_COLOR_NAMES, tagDotClass, type TagColorName } from "../workbench/utils"
import { toast } from "../../store/toast"

// 标签分区：调色板的唯一管理入口（工作台表格里只留指派和就地新建）。
// 顺序就是优先级——服务端按数组下标写 position，未知 id 被忽略但下标照样占一格，
// 所以每次都提交完整顺序，绝不提交局部片段。
interface TagsResponse {
  tags: ResearchTag[]
}

// 八档色相的显示名键位，键名规则是 color + 首字母大写的色相名（见 i18n）。
// 用 Record 钉死：调色板加一档而这里漏一条时，typecheck 先报错，界面上不会出现
// 一颗没有名字的色块。
const TAG_COLOR_LABEL_KEYS: Record<TagColorName, string> = {
  red: "colorRed",
  amber: "colorAmber",
  gray: "colorGray",
  green: "colorGreen",
  teal: "colorTeal",
  orange: "colorOrange",
  violet: "colorViolet",
  blue: "colorBlue",
}

export function TagsSection(props: {
  t: Translator
  onRenaming: (active: boolean) => void
  onConfirm: (message: string, action: () => void) => void
}) {
  const queryClient = useQueryClient()
  const [name, setName] = useState("")
  const tagsQuery = useQuery({
    queryKey: ["research-tags"],
    queryFn: ({ signal }: { signal: AbortSignal }) => listResearchTags(signal),
  })
  const listed = tagsQuery.data?.tags
  const tags = useMemo(() => listed ?? [], [listed])

  // 增删改都会动到论文的 tag_ids（删除会顺带把所有论文上的这个标签摘掉），所以
  // 除了调色板还要刷 ["research"]——它是工作台三种 kind 查询的公共前缀。
  const invalidateAll = () => {
    void queryClient.invalidateQueries({ queryKey: ["research-tags"] })
    void queryClient.invalidateQueries({ queryKey: ["research"] })
  }
  // 重名 409 单独说一句：只报"创建失败"用户会以为是网络问题，然后一直重试。
  const failure = (error: Error, fallback: string) =>
    error instanceof APIError && error.status === 409 ? props.t("tagNameTaken") : fallback

  const createMutation = useMutation({
    mutationFn: (tagName: string) => createResearchTag(tagName),
    onSuccess: () => {
      setName("")
      invalidateAll()
      toast(props.t("tagCreated"))
    },
    onError: (error) => toast(failure(error, props.t("tagCreateFailed"))),
  })
  const renameMutation = useMutation({
    mutationFn: ({ tagID, tagName }: { tagID: string; tagName: string }) =>
      updateResearchTag(tagID, { name: tagName }),
    onSuccess: () => invalidateAll(),
    onError: (error) => toast(failure(error, props.t("tagRenameFailed"))),
  })
  // 换色与改名是同一个 PATCH，但这一格只写颜色那一个字段：服务端的契约是"没带的
  // 字段一律不动"，所以不必再把当前名字原样重发一遍。
  // 传空串就是「自动」：颜色退回调色板下标推出来的那一档。
  const colorMutation = useMutation({
    mutationFn: ({ tagID, color }: { tagID: string; color: string }) =>
      updateResearchTag(tagID, { color }),
    onSuccess: () => invalidateAll(),
    onError: (error) => toast(failure(error, props.t("tagColorFailed"))),
  })
  // 行首色块开关单立一条 mutation：它只写 color_enabled，pending 时不该把整排色块一起
  // 禁掉——用户点完开关往往紧接着就要点色。
  const paintMutation = useMutation({
    mutationFn: ({ tagID, enabled }: { tagID: string; enabled: boolean }) =>
      updateResearchTag(tagID, { color_enabled: enabled }),
    onSuccess: () => invalidateAll(),
    onError: (error) => toast(failure(error, props.t("tagColorFailed"))),
  })
  const deleteMutation = useMutation({
    mutationFn: (tagID: string) => deleteResearchTag(tagID),
    onSuccess: () => {
      invalidateAll()
      toast(props.t("tagDeleted"))
    },
    onError: (error) => toast(failure(error, props.t("tagDeleteFailed"))),
  })
  // 排序只动 position，不碰论文上的关联，所以只刷调色板。缓存先改写：拖完立刻
  // 是新顺序，失败再回滚，沿用工作台论文重排的乐观更新套路。
  const reorderMutation = useMutation({
    mutationFn: (tagIDs: string[]) => reorderResearchTags(tagIDs),
    onMutate: async (tagIDs) => {
      await queryClient.cancelQueries({ queryKey: ["research-tags"] })
      const prev = queryClient.getQueryData<TagsResponse>(["research-tags"])
      queryClient.setQueryData<TagsResponse>(["research-tags"], (old) =>
        old
          ? {
              ...old,
              tags: tagIDs
                .map((id) => old.tags.find((tag) => tag.id === id))
                .filter((tag): tag is ResearchTag => tag !== undefined)
                .map((tag, index) => ({ ...tag, position: index })),
            }
          : old,
      )
      return { prev }
    },
    onError: (error, _tagIDs, context) => {
      if (context?.prev) queryClient.setQueryData(["research-tags"], context.prev)
      toast(failure(error, props.t("tagReorderFailed")))
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["research-tags"] })
    },
  })

  const dragFrom = useRef<string | null>(null)
  const [armed, setArmed] = useState<string | null>(null)
  const [dropHint, setDropHint] = useState<{ id: string; before: boolean } | null>(null)

  const submitCreate = () => {
    const trimmed = name.trim()
    if (!trimmed || createMutation.isPending) return
    createMutation.mutate(trimmed)
  }
  const commit = (next: ResearchTag[]) => reorderMutation.mutate(next.map((tag) => tag.id))
  // 同一枚色块再点一次就是"没打算改"，不发请求（PATCH 成功也会整栏刷新，
  // 白闪一次）。
  const commitColor = (tag: ResearchTag, color: string) => {
    if (tag.color === color || colorMutation.isPending) return
    colorMutation.mutate({ tagID: tag.id, color })
  }
  const move = (index: number, delta: number) => {
    const target = index + delta
    if (target < 0 || target >= tags.length) return
    const next = tags.slice()
    const [node] = next.splice(index, 1)
    next.splice(target, 0, node!)
    commit(next)
  }
  const drop = (event: DragEvent<HTMLLIElement>, toID: string) => {
    event.preventDefault()
    const fromID = dragFrom.current
    dragFrom.current = null
    setArmed(null)
    setDropHint(null)
    if (!fromID || fromID === toID) return
    const rect = event.currentTarget.getBoundingClientRect()
    commit(reorderList(tags, fromID, toID, event.clientY < rect.top + rect.height / 2))
  }

  return (
    <section className="preference-section preference-section--flush preference-section--tags">
      <div className="pref-tag-create">
        <input
          className="text-input"
          type="text"
          value={name}
          maxLength={40}
          disabled={createMutation.isPending}
          placeholder={props.t("newTagPlaceholder")}
          aria-label={props.t("newTag")}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault()
              submitCreate()
            }
          }}
        />
        <button
          className="button button--secondary"
          type="button"
          disabled={!name.trim() || createMutation.isPending}
          onClick={submitCreate}
        >
          {createMutation.isPending ? <CircleNotch className="spin" /> : <Plus />}
          {props.t("newTag")}
        </button>
      </div>
      {tagsQuery.isPending ? (
        <p className="preference-empty">{props.t("loading")}</p>
      ) : tagsQuery.isError ? (
        <div role="alert" className="form-error">
          {props.t("researchTagsLoadFailed")}{" "}
          <button
            type="button"
            disabled={tagsQuery.isFetching}
            onClick={() => void tagsQuery.refetch()}
          >
            {props.t("retry")}
          </button>
        </div>
      ) : tags.length === 0 ? (
        <p className="preference-empty">{props.t("noTagsYet")}</p>
      ) : (
        <ul className="pref-tag-list">
          {tags.map((tag, index) => {
            const hint = dropHint?.id === tag.id ? (dropHint.before ? "top" : "bottom") : null
            return (
              <li
                key={tag.id}
                className={`pref-tag-row${hint ? ` pref-tag-row--drop-${hint}` : ""}`}
                // 只有按住把手才给这一行上 draggable：WKWebView 会把整行的
                // mousedown 当拖拽，吞掉改名和按钮的点击（同 shared.tsx 的 Row）。
                draggable={armed === tag.id}
                onPointerDown={(event) =>
                  setArmed((event.target as HTMLElement).closest(".pref-tag-grip") ? tag.id : null)
                }
                onDragStart={(event) => {
                  if (armed !== tag.id) {
                    event.preventDefault()
                    return
                  }
                  dragFrom.current = tag.id
                  event.dataTransfer.effectAllowed = "move"
                  event.dataTransfer.setData("text/pref-tag", tag.id)
                }}
                onDragEnd={() => {
                  dragFrom.current = null
                  setArmed(null)
                  setDropHint(null)
                }}
                onDragOver={(event) => {
                  if (!event.dataTransfer.types.includes("text/pref-tag")) return
                  event.preventDefault()
                  const rect = event.currentTarget.getBoundingClientRect()
                  setDropHint({ id: tag.id, before: event.clientY < rect.top + rect.height / 2 })
                }}
                onDragLeave={() => setDropHint(null)}
                onDrop={(event) => drop(event, tag.id)}
              >
                <span className="pref-tag-grip" aria-hidden="true">
                  ⠿
                </span>
                {/* 色点与工作台同一套：先取标签自己存的颜色，没有自选色才回落到
                    调色板下标推出来的那一档。它不反映右边那个开关——开关管的是行首
                    那块色，标签自己的颜色永远在，这里看一眼就是它真正的样子。 */}
                <i className={`wb-dot ${tagDotClass(index, tag.color)}`} aria-hidden="true" />
                {/* 显示的是存进库的那个名字（不是工作台对旧优先级名的本地化显示），
                    因为这一格要写的就是它。 */}
                <TagNameField
                  value={tag.name}
                  t={props.t}
                  onRenaming={props.onRenaming}
                  onCommit={(tagName) => renameMutation.mutate({ tagID: tag.id, tagName })}
                />
                {/* 第二行：行首色块开关 + 颜色本身。
                    开关管的是这块颜色要不要替它所在的行说话——在研表每行行首那一块色
                    取自这一行最靠前的那枚标签，关掉就是把它让出去。标签自己的颜色不掺和：
                    药丸、色点、下面这排选中那颗的主色环都照旧，重新打开仍是原样。归类的
                    标签（合作者、实证）不该把整行说成很急，这才是这个开关的用途。
                    颜色：八档既有淡底 +「自动」。自动写回空串，意思是"跟随调色板
                    下标"——所以下面这排在拖动顺序之后仍会整体换色；自选色则钉住不动。
                    色块自己不写颜色字面量：底色读同行的 wb-badge--* 挂上来的
                    --wb-badge-hue，与表里的药丸永远同一档色相、同一套深浅分档。 */}
                <span className="pref-tag-colors">
                  <label className="pref-tag-paint" title={props.t("tagColorEnabledHint")}>
                    <input
                      type="checkbox"
                      checked={tag.color_enabled}
                      disabled={paintMutation.isPending}
                      aria-label={`${props.t("tagColorEnabled")}: ${tag.name}`}
                      onChange={(event) =>
                        paintMutation.mutate({ tagID: tag.id, enabled: event.target.checked })
                      }
                    />
                    <span>{props.t("tagColorEnabled")}</span>
                  </label>
                  <span
                    className="pref-tag-color-group"
                    role="group"
                    aria-label={props.t("tagColor")}
                  >
                    <button
                      type="button"
                      className={`pref-tag-color-auto ${
                        tag.color === "" ? "pref-tag-color--on" : ""
                      }`}
                      aria-pressed={tag.color === ""}
                      aria-label={`${props.t("tagColor")}: ${props.t("tagColorAuto")}`}
                      title={props.t("tagColorAuto")}
                      disabled={colorMutation.isPending}
                      onClick={() => commitColor(tag, "")}
                    >
                      {props.t("tagColorAuto")}
                    </button>
                    {TAG_COLOR_NAMES.map((name) => {
                      const on = tag.color === name
                      const label = props.t(TAG_COLOR_LABEL_KEYS[name])
                      return (
                        <button
                          key={name}
                          type="button"
                          className={`pref-tag-swatch wb-badge--${name} ${
                            on ? "pref-tag-swatch--on" : ""
                          }`}
                          aria-pressed={on}
                          aria-label={`${props.t("tagColor")}: ${label}`}
                          title={label}
                          disabled={colorMutation.isPending}
                          onClick={() => commitColor(tag, name)}
                        />
                      )
                    })}
                  </span>
                </span>
                <span className="pref-tag-actions">
                  <button
                    className="icon-button icon-button--small"
                    type="button"
                    aria-label={`${props.t("moveUp")} ${tag.name}`}
                    title={props.t("moveUp")}
                    disabled={index === 0 || reorderMutation.isPending}
                    onClick={() => move(index, -1)}
                  >
                    <ArrowUp />
                  </button>
                  <button
                    className="icon-button icon-button--small"
                    type="button"
                    aria-label={`${props.t("moveDown")} ${tag.name}`}
                    title={props.t("moveDown")}
                    disabled={index === tags.length - 1 || reorderMutation.isPending}
                    onClick={() => move(index, 1)}
                  >
                    <ArrowDown />
                  </button>
                  <button
                    className="icon-button icon-button--small pref-tag-delete"
                    type="button"
                    aria-label={`${props.t("delete")} ${tag.name}`}
                    title={props.t("delete")}
                    onClick={() =>
                      props.onConfirm(props.t("deleteTagConfirm").replace("{name}", tag.name), () =>
                        deleteMutation.mutate(tag.id),
                      )
                    }
                  >
                    <Trash />
                  </button>
                </span>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

// 改名沿用工作台 InlineText 的提交语义（Enter/失焦写回，Esc 放弃），但进编辑是
// 单击：这一格不在可拖拽的表体里，没有"单击被行选中抢走"的顾虑，双击才能改在这份
// 清单里只是个隐藏手势。样式用偏好面板自己的类名（工作台那份带表格格的负 margin）。
// onRenaming 是这格存在的全部理由：Esc 在偏好面板里意味着"关掉整页设置"，而 Radix
// 的判定发生在 document 的捕获阶段，所以只能由对话框的 onEscapeKeyDown 放行，
// 在这里 stopPropagation 是拦不住的。
function TagNameField(props: {
  value: string
  t: Translator
  onRenaming: (active: boolean) => void
  onCommit: (name: string) => void
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(props.value)
  const inputRef = useRef<HTMLInputElement | null>(null)

  // 编辑中途整栏被换掉（切标签页、列表重取）时不能把闸门留在开启状态，
  // 否则偏好面板就再也按不动 Esc 了。
  const { onRenaming } = props
  useEffect(() => {
    onRenaming(editing)
    return () => onRenaming(false)
  }, [editing, onRenaming])

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus()
      inputRef.current?.select()
    }
  }, [editing])

  const start = () => {
    setDraft(props.value)
    setEditing(true)
  }
  const commit = () => {
    setEditing(false)
    const next = draft.trim()
    if (next !== props.value) props.onCommit(next)
  }

  if (editing) {
    return (
      <input
        ref={inputRef}
        className="text-input pref-tag-name-input"
        type="text"
        value={draft}
        maxLength={40}
        aria-label={props.value}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault()
            commit()
          } else if (event.key === "Escape") {
            setDraft(props.value)
            setEditing(false)
          }
        }}
      />
    )
  }
  return (
    <span
      className="pref-tag-name"
      role="button"
      tabIndex={0}
      title={props.t("editHintClick")}
      onClick={start}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault()
          start()
        }
      }}
    >
      {props.value}
    </span>
  )
}
