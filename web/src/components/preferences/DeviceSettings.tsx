import { CircleNotch, LinkSimple, Trash } from "@phosphor-icons/react"

import { useTranslation } from "../../lib/i18n"
import type { PreferencesDialogProps } from "../PreferencesDialog"

export function DeviceSettings(
  props: Pick<
    PreferencesDialogProps,
    | "devices"
    | "devicesLoading"
    | "onRetryDevices"
    | "revokingDeviceID"
    | "onCreatePairingCode"
    | "onRevokeDevice"
    | "pairingCode"
    | "pairingCodePending"
  > & { confirm: (message: string, action: () => void) => void },
) {
  const { t, locale } = useTranslation()
  const activeDevices = props.devices.filter((device) => !device.revoked_at)

  return (
    <section className="preference-section preference-section--flush">
      <div className="preference-heading preference-heading--intro">
        <div>
          <h2>{t("devices")}</h2>
          <p>{t("devicesDescription")}</p>
        </div>
        <button
          className="button button--secondary"
          type="button"
          disabled={props.pairingCodePending}
          onClick={props.onCreatePairingCode}
        >
          {props.pairingCodePending ? <CircleNotch className="spin" /> : <LinkSimple />}
          {t("pair")}
        </button>
      </div>
      {props.pairingCode && (
        <div className="pairing-code-display">
          <strong>{props.pairingCode.code}</strong>
          <time dateTime={props.pairingCode.expires_at}>
            {t("expires")}{" "}
            {new Intl.DateTimeFormat(locale, { timeStyle: "short" }).format(
              new Date(props.pairingCode.expires_at),
            )}
          </time>
        </div>
      )}
      <div className="device-list">
        {activeDevices.map((device) => (
          <div className="device-row" key={device.id}>
            <span className="device-row__platform">
              {device.platform.slice(0, 1).toUpperCase()}
            </span>
            <span>
              <strong>{device.name}</strong>
              <small>
                {device.last_seen_at
                  ? `${t("seen")} ${new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(new Date(device.last_seen_at))}`
                  : t("notConnectedYet")}
              </small>
            </span>
            <button
              className="icon-button"
              type="button"
              aria-label={`${t("revokeDevice")} ${device.name}`}
              title={t("revokeDevice")}
              disabled={Boolean(props.revokingDeviceID)}
              onClick={() =>
                props.confirm(
                  t("confirmRevokeDevice").replace("{name}", () => device.name),
                  () => props.onRevokeDevice(device.id),
                )
              }
            >
              {props.revokingDeviceID === device.id ? <CircleNotch className="spin" /> : <Trash />}
            </button>
          </div>
        ))}
      </div>
      {props.onRetryDevices ? (
        <div role="alert" className="form-error">
          {t("devicesLoadFailed")}{" "}
          <button type="button" onClick={props.onRetryDevices}>
            {t("retry")}
          </button>
        </div>
      ) : props.devicesLoading ? (
        <p className="preference-empty">{t("loading")}</p>
      ) : (
        activeDevices.length === 0 && <p className="preference-empty">{t("noPairedDevices")}</p>
      )}
    </section>
  )
}
