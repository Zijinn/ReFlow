import { Brain, Check, PencilSimple, Plus, Trash } from "@phosphor-icons/react"

import { useTranslation } from "../../lib/i18n"
import { useReaderStore } from "../../store/reader"
import type { PreferencesDialogProps } from "../PreferencesDialog"

type ProfileProps = Pick<
  PreferencesDialogProps,
  | "aiProfiles"
  | "aiUsage"
  | "onAddAIProfile"
  | "onEditAIProfile"
  | "onToggleAIProfile"
  | "onDefaultAIProfile"
  | "onDeleteAIProfile"
>
type TagSourceProps = Pick<PreferencesDialogProps, "folders" | "subscriptions"> & {
  autoTagSearch: string
  setAutoTagSearch: (term: string) => void
}
export function AISettings(props: ProfileProps & TagSourceProps) {
  const { t } = useTranslation()
  const alwaysTranslateTitles = useReaderStore((state) => state.alwaysTranslateTitles)
  const alwaysTranslateContent = useReaderStore((state) => state.alwaysTranslateContent)
  const setAlwaysTranslateTitles = useReaderStore((state) => state.setAlwaysTranslateTitles)
  const setAlwaysTranslateContent = useReaderStore((state) => state.setAlwaysTranslateContent)
  const enabledAI = props.aiProfiles.some((profile) => profile.enabled)

  return (
    <>
      <section className="preference-section preference-section--automation">
        <div className="preference-heading preference-heading--intro">
          <div>
            <h2>{t("automaticTranslation")}</h2>
            <p>{enabledAI ? t("aiProviderDescription") : t("automaticTranslationNeedsProvider")}</p>
          </div>
        </div>
        <label className="preference-switch-row">
          <span>
            <strong>{t("alwaysTranslateTitles")}</strong>
            <small>{t("alwaysTranslateTitlesDescription")}</small>
          </span>
          <input
            type="checkbox"
            checked={alwaysTranslateTitles}
            disabled={!enabledAI}
            onChange={(event) => setAlwaysTranslateTitles(event.target.checked)}
          />
          <i aria-hidden="true" />
        </label>
        <label className="preference-switch-row">
          <span>
            <strong>{t("alwaysTranslateContent")}</strong>
            <small>{t("alwaysTranslateContentDescription")}</small>
          </span>
          <input
            type="checkbox"
            checked={alwaysTranslateContent}
            disabled={!enabledAI}
            onChange={(event) => setAlwaysTranslateContent(event.target.checked)}
          />
          <i aria-hidden="true" />
        </label>
      </section>

      <AutomaticTags {...props} enabledAI={enabledAI} />
      <ProfileList {...props} />
    </>
  )
}

function ProfileList(props: ProfileProps) {
  const { t, locale } = useTranslation()
  return (
    <section className="preference-section preference-section--flush">
      <div className="preference-heading preference-heading--intro">
        <div>
          <h2>{t("aiProviders")}</h2>
          <p>{t("aiProviderDescription")}</p>
        </div>
        <button className="button button--secondary" type="button" onClick={props.onAddAIProfile}>
          <Plus />
          {t("add")}
        </button>
      </div>
      <div className="sync-account-list">
        {props.aiProfiles.map((profile) => (
          <div className="sync-account-row" key={profile.id}>
            <label
              className="sync-account-toggle"
              title={profile.enabled ? t("disableProvider") : t("enableProvider")}
            >
              <input
                type="checkbox"
                checked={profile.enabled}
                onChange={(event) => props.onToggleAIProfile(profile.id, event.target.checked)}
              />
              <span className="sr-only">
                {t("enable")} {profile.name}
              </span>
            </label>
            <span className="sync-account-copy">
              <strong>
                <Brain />
                {profile.name}
              </strong>
              <small className={profile.last_error_message ? "sync-account-error" : undefined}>
                {profile.last_error_message ??
                  `${profile.model}${profile.is_default ? ` · ${t("default")}` : ""}`}
              </small>
            </span>
            <span className="sync-account-actions">
              <button
                className="icon-button"
                type="button"
                aria-label={`${t("edit")} ${profile.name}`}
                title={t("editAIProvider")}
                onClick={() => props.onEditAIProfile(profile)}
              >
                <PencilSimple />
              </button>
              <button
                className={profile.is_default ? "icon-button icon-button--active" : "icon-button"}
                type="button"
                aria-label={`${t("useByDefault")} ${profile.name}`}
                title={t("makeDefault")}
                disabled={profile.is_default}
                onClick={() => props.onDefaultAIProfile(profile.id)}
              >
                <Check />
              </button>
              <button
                className="icon-button"
                type="button"
                aria-label={`${t("delete")} ${profile.name}`}
                title={t("deleteAIProvider")}
                onClick={() => props.onDeleteAIProfile(profile.id)}
              >
                <Trash />
              </button>
            </span>
          </div>
        ))}
        {props.aiProfiles.length === 0 && <p className="preference-empty">{t("noAIProviders")}</p>}
      </div>
      {props.aiUsage && (
        <p className="ai-usage">
          {new Intl.NumberFormat(locale).format(props.aiUsage.total_tokens)} {t("tokensUsed")}
        </p>
      )}
    </section>
  )
}

function AutomaticTags(props: TagSourceProps & { enabledAI: boolean }) {
  const { t, locale } = useTranslation()
  const { autoTagSearch, setAutoTagSearch, enabledAI } = props
  const autoAcademicTags = useReaderStore((state) => state.autoAcademicTags)
  const autoAcademicTagFolderIDs = useReaderStore((state) => state.autoAcademicTagFolderIDs)
  const autoAcademicTagFeedIDs = useReaderStore((state) => state.autoAcademicTagFeedIDs)
  const setAutoAcademicTags = useReaderStore((state) => state.setAutoAcademicTags)
  const setAutoAcademicTagFolderIDs = useReaderStore((state) => state.setAutoAcademicTagFolderIDs)
  const setAutoAcademicTagFeedIDs = useReaderStore((state) => state.setAutoAcademicTagFeedIDs)
  const normalizedAutoTagSearch = autoTagSearch.trim().toLocaleLowerCase(locale)
  const visibleAutoTagFolders = props.folders.filter(
    (folder) =>
      normalizedAutoTagSearch === "" ||
      folder.name.toLocaleLowerCase(locale).includes(normalizedAutoTagSearch),
  )
  const visibleAutoTagSubscriptions = props.subscriptions.filter(
    (subscription) =>
      normalizedAutoTagSearch === "" ||
      `${subscription.title} ${subscription.feed_url}`
        .toLocaleLowerCase(locale)
        .includes(normalizedAutoTagSearch),
  )

  return (
    <section className="preference-section preference-section--auto-tags">
      <div className="preference-heading preference-heading--intro">
        <div>
          <h2>{t("automaticTags")}</h2>
          <p>{t("automaticTagsDescription")}</p>
        </div>
        <label className="preference-switch preference-switch--inline">
          <input
            type="checkbox"
            checked={autoAcademicTags}
            disabled={!enabledAI}
            aria-label={t("automaticTags")}
            onChange={(event) => setAutoAcademicTags(event.target.checked)}
          />
          <i aria-hidden="true" />
        </label>
      </div>
      {autoAcademicTags && (
        <div className="auto-tag-settings">
          <label className="auto-tag-search">
            <span>{t("automaticTagScope")}</span>
            <input
              className="text-input"
              type="search"
              value={autoTagSearch}
              placeholder={t("searchFoldersAndSubscriptions")}
              onChange={(event) => setAutoTagSearch(event.target.value)}
            />
          </label>
          <p className="auto-tag-selection-summary">
            {t("automaticTagSelectionSummary")
              .replace("{folders}", String(autoAcademicTagFolderIDs.length))
              .replace("{feeds}", String(autoAcademicTagFeedIDs.length))}
          </p>
          <div className="auto-tag-scope-grid">
            <TagScope
              title={t("folders")}
              empty={t("noFolders")}
              items={visibleAutoTagFolders.map((f) => ({ id: f.id, label: f.name }))}
              selected={autoAcademicTagFolderIDs}
              onChange={setAutoAcademicTagFolderIDs}
            />
            <TagScope
              title={t("subscriptions")}
              empty={t("noSubscriptions")}
              items={visibleAutoTagSubscriptions.map((s) => ({
                id: s.feed_id,
                label: s.title,
                detail: s.feed_url,
              }))}
              selected={autoAcademicTagFeedIDs}
              onChange={setAutoAcademicTagFeedIDs}
            />
          </div>
          {autoAcademicTagFolderIDs.length === 0 && autoAcademicTagFeedIDs.length === 0 && (
            <p className="field-hint">{t("automaticTagScopeRequired")}</p>
          )}
        </div>
      )}
    </section>
  )
}

function TagScope({
  title,
  empty,
  items,
  selected,
  onChange,
}: {
  title: string
  empty: string
  items: { id: string; label: string; detail?: string }[]
  selected: string[]
  onChange: (ids: string[]) => void
}) {
  const { t } = useTranslation()
  const chosen = new Set(selected)
  const visible = new Set(items.map((item) => item.id))
  return (
    <fieldset>
      <legend>{title}</legend>
      <div className="auto-tag-scope-actions">
        <button type="button" onClick={() => onChange([...new Set([...selected, ...visible])])}>
          {t("selectAll")}
        </button>
        <button type="button" onClick={() => onChange(selected.filter((id) => !visible.has(id)))}>
          {t("clear")}
        </button>
      </div>
      <div className="auto-tag-scope-list">
        {items.map(({ id, label, detail }) => (
          <label key={id}>
            <input
              type="checkbox"
              checked={chosen.has(id)}
              onChange={() =>
                onChange(
                  chosen.has(id) ? selected.filter((value) => value !== id) : [...selected, id],
                )
              }
            />
            <span>
              {detail === undefined ? (
                label
              ) : (
                <>
                  <strong>{label}</strong>
                  <small>{detail}</small>
                </>
              )}
            </span>
          </label>
        ))}
        {!items.length && <span className="preference-empty">{empty}</span>}
      </div>
    </fieldset>
  )
}
