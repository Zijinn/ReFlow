import {
  CalendarBlank,
  CaretDown,
  CaretRight,
  SquaresFour,
  TreeStructure,
} from "@phosphor-icons/react"

import { useTranslation } from "../../lib/i18n"
import { useReaderStore } from "../../store/reader"
import { RESEARCH_TABS } from "../workbench/researchTabs"
import { TASK_VIEWS } from "../workbench/taskViews"

export function WorkbenchNavigation() {
  const { t } = useTranslation()
  const workbenchModule = useReaderStore((state) => state.workbenchModule)
  const setWorkbenchModule = useReaderStore((state) => state.setWorkbenchModule)
  const workbenchTab = useReaderStore((state) => state.workbenchTab)
  const setWorkbenchTab = useReaderStore((state) => state.setWorkbenchTab)
  const taskView = useReaderStore((state) => state.taskView)
  const setTaskView = useReaderStore((state) => state.setTaskView)
  const expandedWorkbenchModules = useReaderStore((state) => state.expandedWorkbenchModules)
  const toggleWorkbenchModuleExpanded = useReaderStore(
    (state) => state.toggleWorkbenchModuleExpanded,
  )
  return (
    <nav className="sidebar-workbench-nav" aria-label={t("workbench")}>
      <button
        className="sidebar-workbench-nav__item"
        type="button"
        aria-current={workbenchModule === "calendar" ? "page" : undefined}
        onClick={() => setWorkbenchModule("calendar")}
      >
        <CalendarBlank
          aria-hidden="true"
          size={19}
          weight={workbenchModule === "calendar" ? "fill" : "regular"}
        />
        <span>{t("moduleCalendar")}</span>
      </button>
      <button
        className="sidebar-workbench-nav__item"
        type="button"
        aria-current={workbenchModule === "tasks" ? "page" : undefined}
        aria-expanded={expandedWorkbenchModules.tasks}
        onClick={() => {
          if (workbenchModule === "tasks") toggleWorkbenchModuleExpanded("tasks")
          else setWorkbenchModule("tasks")
        }}
      >
        <TreeStructure
          aria-hidden="true"
          size={19}
          weight={workbenchModule === "tasks" ? "fill" : "regular"}
        />
        <span>{t("moduleTasks")}</span>
        {expandedWorkbenchModules.tasks ? (
          <CaretDown aria-hidden="true" size={14} className="sidebar-workbench-nav__chevron" />
        ) : (
          <CaretRight aria-hidden="true" size={14} className="sidebar-workbench-nav__chevron" />
        )}
      </button>
      {expandedWorkbenchModules.tasks && (
        <div
          id="sidebar-task-nav"
          className="sidebar-research-nav sidebar-task-nav"
          role="group"
          aria-label={t("moduleTasks")}
        >
          {TASK_VIEWS.map((entry) => (
            <button
              key={entry.id}
              className="sidebar-research-nav__item sidebar-task-nav__item"
              type="button"
              aria-current={
                workbenchModule === "tasks" && taskView === entry.id ? "page" : undefined
              }
              onClick={() => {
                setWorkbenchModule("tasks")
                setTaskView(entry.id)
              }}
            >
              <entry.Icon
                aria-hidden="true"
                size={16}
                weight={workbenchModule === "tasks" && taskView === entry.id ? "fill" : "regular"}
              />
              <span>{t(entry.labelKey)}</span>
            </button>
          ))}
        </div>
      )}
      <button
        className="sidebar-workbench-nav__item"
        type="button"
        aria-current={workbenchModule === "research" ? "page" : undefined}
        aria-expanded={expandedWorkbenchModules.research}
        onClick={() => {
          if (workbenchModule === "research") toggleWorkbenchModuleExpanded("research")
          else setWorkbenchModule("research")
        }}
      >
        <SquaresFour
          aria-hidden="true"
          size={19}
          weight={workbenchModule === "research" ? "fill" : "regular"}
        />
        <span>{t("moduleResearch")}</span>
        {expandedWorkbenchModules.research ? (
          <CaretDown aria-hidden="true" size={14} className="sidebar-workbench-nav__chevron" />
        ) : (
          <CaretRight aria-hidden="true" size={14} className="sidebar-workbench-nav__chevron" />
        )}
      </button>
      {expandedWorkbenchModules.research && (
        <div
          id="sidebar-research-nav"
          className="sidebar-research-nav"
          role="group"
          aria-label={t("moduleResearch")}
        >
          {RESEARCH_TABS.map((entry) => (
            <button
              key={entry.id}
              className="sidebar-research-nav__item"
              type="button"
              aria-current={
                workbenchModule === "research" && workbenchTab === entry.id ? "page" : undefined
              }
              onClick={() => {
                setWorkbenchModule("research")
                setWorkbenchTab(entry.id)
              }}
            >
              <entry.Icon
                aria-hidden="true"
                size={16}
                weight={
                  workbenchModule === "research" && workbenchTab === entry.id ? "fill" : "regular"
                }
              />
              <span>{t(entry.labelKey)}</span>
            </button>
          ))}
        </div>
      )}
    </nav>
  )
}
