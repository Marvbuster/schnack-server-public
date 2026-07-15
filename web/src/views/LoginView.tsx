// QR-Login (§2, §5.5). Channel erzeugen, QR + Sicherheitscode zeigen, pollen, Identity ablegen.
import { useCallback, useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { API_URL, POLL_INTERVAL_MS, QR_PROTOCOL_VERSION, QR_TYPE } from "../config";
import { createChannel, pollChannel } from "../api/webAuth";
import { ApiError } from "../api/http";
import type { CreateChannelResponse, PollAuthorized, QrPayload } from "../api/types";
import { generateEphemeral, securityCode } from "../crypto/webLogin";
import { LanguageSwitcher, useI18n } from "../i18n";
import { apiErrorText } from "../i18n/errorText";
import { useAuthStore } from "../store/authStore";

type Phase = "loading" | "waiting" | "expired" | "declined" | "error";

function detectWebDevice(): string {
  const ua = navigator.userAgent;
  let browser = "Browser";
  if (/Edg\//.test(ua)) browser = "Edge";
  else if (/OPR\//.test(ua)) browser = "Opera";
  else if (/Chrome\//.test(ua)) browser = "Chrome";
  else if (/Firefox\//.test(ua)) browser = "Firefox";
  else if (/Safari\//.test(ua)) browser = "Safari";
  let os = "";
  if (/Mac OS X/.test(ua)) os = "macOS";
  else if (/Windows/.test(ua)) os = "Windows";
  else if (/Android/.test(ua)) os = "Android";
  else if (/(iPhone|iPad)/.test(ua)) os = "iOS";
  else if (/Linux/.test(ua)) os = "Linux";
  return (os ? `${browser} · ${os}` : browser).slice(0, 64);
}

export default function LoginView() {
  const { t } = useI18n();
  const completeLogin = useAuthStore((s) => s.completeLogin);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const webEphPrivRef = useRef<Uint8Array | null>(null); // NIE persistiert
  const secretRef = useRef<string | null>(null);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [phase, setPhase] = useState<Phase>("loading");
  const [code, setCode] = useState("");
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [errorMsg, setErrorMsg] = useState("");

  const stopPolling = () => {
    if (pollTimer.current) {
      clearTimeout(pollTimer.current);
      pollTimer.current = null;
    }
  };

  const handleAuthorized = useCallback(
    async (poll: PollAuthorized) => {
      const webEphPriv = webEphPrivRef.current;
      if (!webEphPriv) return;
      const result = await completeLogin(poll, webEphPriv);
      if (!result.ok) {
        setErrorMsg(t("login.auth_failed_error"));
        setPhase("error");
      }
      // Bei Erfolg wechselt App via authStore.status auf die Shell.
    },
    [completeLogin],
  );

  const startChannel = useCallback(async () => {
    stopPolling();
    setPhase("loading");
    setErrorMsg("");
    try {
      const eph = generateEphemeral();
      webEphPrivRef.current = eph.priv;

      const channel: CreateChannelResponse = await createChannel({
        webPub: eph.pubB64,
        deviceInfo: detectWebDevice(),
      });
      secretRef.current = channel.channelSecret;

      const qr: QrPayload = {
        v: QR_PROTOCOL_VERSION,
        t: QR_TYPE,
        // Das Handy braucht eine ABSOLUTE Server-Origin. Bei same-origin-PROD ist
        // API_URL leer ⇒ die Origin des Browsers senden (= der Server, der das SPA serviert).
        apiUrl: API_URL || window.location.origin,
        channelId: channel.channelId,
        webPub: eph.pubB64,
        webDevice: detectWebDevice(),
      };
      if (canvasRef.current) {
        await QRCode.toCanvas(canvasRef.current, JSON.stringify(qr), {
          errorCorrectionLevel: "M",
          margin: 2,
          width: 240,
          color: { dark: "#0E0F12", light: "#FFFFFF" },
        });
      }
      setCode(securityCode(channel.channelId, eph.pubB64));

      const expiresAt = new Date(channel.expiresAt).getTime();
      setSecondsLeft(Math.max(0, Math.round((expiresAt - Date.now()) / 1000)));
      setPhase("waiting");

      const poll = async () => {
        const secret = secretRef.current;
        if (!secret) return;
        try {
          const res = await pollChannel(channel.channelId, secret);
          if (res.status === "authorized") {
            stopPolling();
            await handleAuthorized(res);
            return;
          }
          if (res.status === "declined") {
            stopPolling();
            setPhase("declined");
            return;
          }
          // pending → weiter pollen
          pollTimer.current = setTimeout(poll, POLL_INTERVAL_MS);
        } catch (e) {
          if (e instanceof ApiError && e.status === 410) {
            stopPolling();
            setPhase("expired");
            return;
          }
          // Transienter Fehler → weiter pollen
          pollTimer.current = setTimeout(poll, POLL_INTERVAL_MS);
        }
      };
      pollTimer.current = setTimeout(poll, POLL_INTERVAL_MS);
    } catch (e) {
      setErrorMsg(
        e instanceof ApiError ? apiErrorText(t, e) : t("login.connection_error"),
      );
      setPhase("error");
    }
  }, [handleAuthorized]);

  // Countdown-Tick.
  useEffect(() => {
    if (phase !== "waiting") return;
    const t = setInterval(() => {
      setSecondsLeft((s) => {
        if (s <= 1) {
          clearInterval(t);
          return 0;
        }
        return s - 1;
      });
    }, 1000);
    return () => clearInterval(t);
  }, [phase]);

  // Erststart + Cleanup.
  useEffect(() => {
    void startChannel();
    return () => stopPolling();
  }, [startChannel]);

  return (
    <div className="login-root">
      <div className="login-card">
        <LanguageSwitcher className="lang-switcher login-lang" />
        <h1 className="brand">Schnack</h1>
        <p className="login-sub">{t("login.subtitle")}</p>

        <div className="qr-wrap" data-phase={phase}>
          <canvas ref={canvasRef} className="qr-canvas" width={240} height={240} />
          {phase === "loading" && <div className="qr-overlay">{t("login.qr_generating")}</div>}
          {phase === "expired" && <div className="qr-overlay">{t("login.qr_expired")}</div>}
          {phase === "declined" && <div className="qr-overlay">{t("login.qr_declined")}</div>}
          {phase === "error" && <div className="qr-overlay qr-error">{errorMsg}</div>}
        </div>

        {phase === "waiting" && (
          <>
            <div className="sec-code">
              <span className="sec-code-label">{t("login.security_code_label")}</span>
              <span className="sec-code-value">{code}</span>
            </div>
            <p className="countdown">{t("login.countdown", { seconds: secondsLeft })}</p>
            <ol className="login-steps">
              <li>{t("login.step_open")}</li>
              <li>{t("login.step_settings")}</li>
              <li>{t("login.step_scan")}</li>
            </ol>
            <p className="login-hint">{t("login.waiting_hint")}</p>
          </>
        )}

        {(phase === "expired" || phase === "declined" || phase === "error") && (
          <button className="btn-primary" onClick={() => void startChannel()}>
            {t("login.new_code_button")}
          </button>
        )}
      </div>
    </div>
  );
}
