import * as Dialog from "@radix-ui/react-dialog"
import { Brain, CircleNotch, X } from "@phosphor-icons/react"
import { type FormEvent, useEffect, useEffectEvent, useRef, useState } from "react"

import { listAIModels, type CreateAIProfileInput } from "../api/client"
import type { AIProfile, AIProvider, AIProviderID } from "../api/types"
import { useTranslation } from "../lib/i18n"

/**
 * What PATCH /ai/profiles/{id} can actually change. `provider` is not updatable
 * and `is_default` stays on the row's own control, so neither is sent here;
 * `api_key` is present only when the user typed one, because an explicit empty
 * key overwrites the stored secret instead of keeping it.
 */
export interface EditAIProfileInput {
  name: string
  endpoint: string
  model: string
  allow_private_network: boolean
  remote_content_approved: boolean
  api_key?: string
}

interface AIProfileDialogProps {
  open: boolean
  providers: AIProvider[]
  providersLoading?: boolean
  onRetryProviders?: () => void
  /** Present means edit mode: the form is prefilled from this profile. */
  profile?: AIProfile
  pending: boolean
  error: Error | null
  onOpenChange: (open: boolean) => void
  onCreate: (input: CreateAIProfileInput) => void
  onSave: (input: EditAIProfileInput) => void
}

const defaults: Record<AIProviderID, { endpoint: string; model: string }> = {
  openai_compatible: { endpoint: "https://api.openai.com/v1", model: "gpt-4.1-mini" },
  ollama: { endpoint: "http://127.0.0.1:11434", model: "qwen3:8b" },
  magpie: { endpoint: "http://127.0.0.1:3425/v1", model: "" },
}

function providerDraft(provider: AIProviderID, original: AIProfileDialogProps["profile"]) {
  const profile = original?.provider === provider ? original : undefined
  return {
    name: profile?.name ?? "",
    endpoint: profile?.endpoint ?? defaults[provider].endpoint,
    model: profile?.model ?? defaults[provider].model,
    apiKey: "",
    temperature: 0.2,
    allowPrivate: profile?.allow_private_network ?? provider !== "openai_compatible",
    privacyApproved: profile?.remote_content_approved ?? false,
    isDefault: !original,
  }
}

function useProviderModels(
  provider: AIProviderID,
  providerName: string | undefined,
  profile: AIProfileDialogProps["profile"],
  current: ReturnType<typeof providerDraft>,
) {
  const { endpoint, allowPrivate, apiKey } = current
  const magpie = provider === "magpie"
  const [models, setModels] = useState<string[] | "loading" | "failed" | null>(null)
  const loadingModels = models === "loading" || (magpie && models === null && !!providerName)
  const request = useRef<AbortController | null>(null)
  function resetModels() {
    request.current?.abort()
    setModels(null)
  }
  function fetchModels() {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    void listAIModels(
      {
        provider,
        endpoint: endpoint.trim(),
        allow_private_network: allowPrivate,
        profile_id: profile?.endpoint === endpoint.trim() ? profile.id : undefined,
        api_key: apiKey.trim() || undefined,
      },
      controller.signal,
    )
      .then(({ items }) => {
        if (!controller.signal.aborted) setModels(items)
      })
      .catch(() => {
        if (!controller.signal.aborted) setModels("failed")
      })
  }
  const autoLoad = useEffectEvent(() => {
    if (magpie && providerName) fetchModels()
  })
  useEffect(() => {
    autoLoad()
    return () => request.current?.abort()
  }, [provider, providerName])

  return {
    resetModels,
    models,
    loadingModels,
    load: () => {
      setModels("loading")
      fetchModels()
    },
  }
}

function ModelControls({
  models,
  loadingModels,
  load,
  model,
  disabled,
  onChange,
}: Omit<ReturnType<typeof useProviderModels>, "resetModels"> & {
  model: string
  disabled: boolean
  onChange: (value: string) => void
}) {
  const { t } = useTranslation()
  return (
    <>
      <div className="ai-model-controls">
        <button
          className="button button--secondary"
          type="button"
          disabled={disabled || loadingModels}
          onClick={load}
        >
          {loadingModels ? t("loading") : t("aiFetchModels")}
        </button>
        {Array.isArray(models) && models.length > 0 && (
          <select
            className="select-input"
            id="ai-model-list"
            aria-label={t("aiAvailableModels")}
            value={models.includes(model) ? model : ""}
            onChange={(event) => onChange(event.target.value)}
          >
            <option value="">
              {model ? t("aiManualModel") : `${t("aiAvailableModels")} (${models.length})`}
            </option>
            {models.map((id) => (
              <option value={id} key={id}>
                {id}
              </option>
            ))}
          </select>
        )}
      </div>
      {models === "failed" && (
        <p className="form-error" role="alert">
          {t("aiModelsFailed")}
        </p>
      )}
      {Array.isArray(models) && !models.length && (
        <p className="field-hint" role="status">
          {t("aiNoModels")}
        </p>
      )}
    </>
  )
}
export function AIProfileDialog(props: AIProfileDialogProps) {
  const { t } = useTranslation()
  const providers = props.providers.filter((item) => Object.hasOwn(defaults, item.id))
  const [selected, setSelected] = useState(props.profile?.provider)
  const provider =
    selected ??
    providers.find((item) => item.id === "openai_compatible")?.id ??
    providers[0]?.id ??
    "openai_compatible"
  const providerName = providers.find((item) => item.id === provider)?.name
  const profile = props.profile?.provider === provider ? props.profile : undefined
  const editing = !!profile
  const magpie = provider === "magpie"
  const draft = providerDraft(provider, props.profile)
  const [drafts, setDrafts] = useState<Partial<Record<AIProviderID, typeof draft>>>({})
  const current = drafts[provider] ?? draft
  const { name, endpoint, model, apiKey, temperature, allowPrivate, privacyApproved, isDefault } =
    current
  const update = (patch: Partial<typeof draft>) =>
    setDrafts({ ...drafts, [provider]: { ...current, ...patch } })
  const ready =
    !!providerName &&
    endpoint.trim() !== "" &&
    model.trim() !== "" &&
    (!(magpie || isRemoteEndpoint(endpoint)) || privacyApproved)

  const models = useProviderModels(provider, providerName, profile, current)
  const { resetModels } = models
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!ready) return

    const fields = {
      name: name.trim() || providerName,
      endpoint: endpoint.trim(),
      model: model.trim(),
      allow_private_network: allowPrivate,
      remote_content_approved: privacyApproved,
    }
    if (profile) {
      // An empty edit leaves the encrypted key untouched.
      props.onSave({ ...fields, ...(apiKey.trim() ? { api_key: apiKey.trim() } : {}) })
    } else {
      props.onCreate({
        ...fields,
        provider,
        api_key: apiKey.trim(),
        settings: { temperature },
        is_default: isDefault,
      })
    }
  }
  return (
    <Dialog.Root open={props.open} onOpenChange={props.onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog-content" aria-describedby={undefined}>
          <div className="dialog-header">
            <Dialog.Title>{editing ? t("editAIProvider") : t("addAIProvider")}</Dialog.Title>
            <Dialog.Close asChild>
              <button
                className="icon-button"
                type="button"
                aria-label={t("close")}
                title={t("close")}
              >
                <X />
              </button>
            </Dialog.Close>
          </div>
          <form className="dialog-form" onSubmit={submit}>
            <label className="field-label" htmlFor="ai-provider">
              {t("provider")}
            </label>
            <select
              id="ai-provider"
              className="select-input"
              value={providerName ? provider : ""}
              disabled={!providers.length || props.pending}
              onChange={(event) => {
                resetModels()
                setSelected(event.target.value as AIProviderID)
              }}
            >
              {!providerName && (
                <option disabled value="">
                  {t(props.providersLoading ? "loading" : "aiNoProviders")}
                </option>
              )}
              {providers.map((item) => (
                <option value={item.id} key={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
            {!providerName && !props.providersLoading && (
              <button
                type="button"
                className="button button--secondary"
                onClick={props.onRetryProviders}
              >
                {t("retry")}
              </button>
            )}
            {props.profile && <p className="field-hint">{t("aiProviderSwitch")}</p>}
            {magpie && <p className="field-hint">{t("aiMagpieHint")}</p>}
            <label className="field-label" htmlFor="ai-name">
              {t("profileName")}
            </label>
            <input
              id="ai-name"
              className="text-input"
              value={name}
              placeholder={providerName}
              maxLength={120}
              onChange={(event) => update({ name: event.target.value })}
            />
            {!magpie && (
              <>
                <label className="field-label" htmlFor="ai-endpoint">
                  {t("serverURL")}
                </label>
                <input
                  id="ai-endpoint"
                  className="text-input"
                  type="url"
                  inputMode="url"
                  autoComplete="url"
                  value={endpoint}
                  onChange={(event) => {
                    resetModels()
                    update({ endpoint: event.target.value, apiKey: "", privacyApproved: false })
                  }}
                />
              </>
            )}
            {provider === "openai_compatible" && (
              <>
                <label className="field-label" htmlFor="ai-api-key">
                  {t("apiKey")}
                </label>
                <input
                  id="ai-api-key"
                  className="text-input"
                  type="password"
                  autoComplete="off"
                  placeholder={editing ? t("leaveBlankToKeep") : undefined}
                  value={apiKey}
                  onChange={(event) => {
                    resetModels()
                    update({ apiKey: event.target.value })
                  }}
                />
              </>
            )}
            {editing && provider === "openai_compatible" && (
              <p className="field-hint">{t("apiKeyKeepHint")}</p>
            )}
            {!magpie && (
              <label className="checkbox-row" htmlFor="ai-private-network">
                <input
                  id="ai-private-network"
                  type="checkbox"
                  checked={allowPrivate}
                  onChange={(event) => {
                    resetModels()
                    update({ allowPrivate: event.target.checked })
                  }}
                />
                <span>{t("allowPrivateEndpoint")}</span>
              </label>
            )}

            <ModelControls
              {...models}
              model={model}
              disabled={!providerName || !endpoint.trim()}
              onChange={(model) => update({ model })}
            />
            <label className="field-label" htmlFor="ai-model">
              {t("model")}
            </label>
            <input
              id="ai-model"
              className="text-input"
              value={model}
              placeholder={t("aiManualModel")}
              maxLength={200}
              onChange={(event) => update({ model: event.target.value })}
            />
            {/* 编辑模式不放温度滑块：GET /ai/profiles 不返回 settings，回填不了，
                照着默认值发一次 PATCH 反而会把用户存好的温度覆盖掉。 */}
            {!editing && (
              <>
                <label className="field-label" htmlFor="ai-temperature">
                  {t("temperature")}
                </label>
                <div className="range-row">
                  <input
                    id="ai-temperature"
                    className="range-input"
                    type="range"
                    min="0"
                    max="2"
                    step="0.1"
                    value={temperature}
                    onChange={(event) => update({ temperature: Number(event.target.value) })}
                  />
                  <output className="range-output" htmlFor="ai-temperature">
                    {temperature.toFixed(1)}
                  </output>
                </div>
              </>
            )}
            <label className="checkbox-row privacy-confirmation" htmlFor="ai-privacy">
              <input
                id="ai-privacy"
                type="checkbox"
                checked={privacyApproved}
                onChange={(event) => update({ privacyApproved: event.target.checked })}
              />
              <span>{t("articleMayBeSent")}</span>
            </label>
            {/* 默认提供商由列表行的 Check 按钮负责：这里再放一个开关，取消勾选会把
                唯一的默认提供商清空，而 PATCH 没有“重新指派”的语义。 */}
            {!editing && (
              <label className="checkbox-row" htmlFor="ai-default">
                <input
                  id="ai-default"
                  type="checkbox"
                  checked={isDefault}
                  onChange={(event) => update({ isDefault: event.target.checked })}
                />
                <span>{t("defaultAIProvider")}</span>
              </label>
            )}
            {props.error && (
              <p className="form-error" role="alert">
                {props.error.message}
              </p>
            )}
            <div className="dialog-actions dialog-actions--end">
              <button
                className="button button--primary"
                type="submit"
                disabled={props.pending || !ready}
              >
                {props.pending ? <CircleNotch className="spin" /> : <Brain />}
                {editing ? t("saveChanges") : t("addProvider")}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function isRemoteEndpoint(endpoint: string) {
  try {
    const host = new URL(endpoint).hostname
    return host !== "localhost" && host !== "127.0.0.1" && host !== "::1"
  } catch {
    return true
  }
}
