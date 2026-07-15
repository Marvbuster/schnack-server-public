// Nachrichten-Eingabe. Enter = Senden (Shift+Enter = Zeilenumbruch). Typing-Signale.
// Standort (location-sharing.md): MapPin-Button öffnet Menü — aktueller Standort ODER
// Live-Share (15 min / 1 h / 8 h). Die eigentliche Geolocation/E2E macht der Aufrufer.
import { MapPin } from "lucide-react";
import { type ChangeEvent, useEffect, useRef, useState } from "react";
import { useI18n } from "../../i18n";

interface Props {
  onSend: (text: string) => void;
  onSendMedia: (file: File) => void;
  onSendLocation: () => void;
  onStartLiveLocation: (durationMs: number) => void;
  onTyping: (isTyping: boolean) => void;
}

const LIVE_CHOICES = [
  { key: "location.duration_15m", ms: 15 * 60_000 },
  { key: "location.duration_1h", ms: 60 * 60_000 },
  { key: "location.duration_8h", ms: 8 * 60 * 60_000 },
] as const;

export default function Composer({
  onSend,
  onSendMedia,
  onSendLocation,
  onStartLiveLocation,
  onTyping,
}: Props) {
  const { t } = useI18n();
  const [text, setText] = useState("");
  const [locMenu, setLocMenu] = useState(false);
  const typingRef = useRef(false);
  const stopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const pickFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) onSendMedia(file);
    e.target.value = ""; // gleiche Datei erneut wählbar
  };

  const setTyping = (on: boolean) => {
    if (typingRef.current === on) return;
    typingRef.current = on;
    onTyping(on);
  };

  useEffect(() => {
    return () => {
      if (stopTimer.current) clearTimeout(stopTimer.current);
      if (typingRef.current) onTyping(false);
    };
  }, [onTyping]);

  // Standort-Menü bei Klick außerhalb schließen.
  useEffect(() => {
    if (!locMenu) return;
    const close = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setLocMenu(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [locMenu]);

  const handleChange = (v: string) => {
    setText(v);
    if (v.trim()) {
      setTyping(true);
      if (stopTimer.current) clearTimeout(stopTimer.current);
      stopTimer.current = setTimeout(() => setTyping(false), 2500);
    } else {
      setTyping(false);
    }
  };

  const submit = () => {
    const body = text.trim();
    if (!body) return;
    onSend(body);
    setText("");
    setTyping(false);
  };

  return (
    <div className="composer">
      <input
        ref={fileRef}
        type="file"
        accept="image/*,video/*"
        hidden
        onChange={pickFile}
      />
      <button
        className="composer-attach"
        onClick={() => fileRef.current?.click()}
        aria-label={t("composer.attach_a11y")}
        title={t("composer.attach_a11y")}
      >
        +
      </button>
      <div className="composer-location" ref={menuRef}>
        <button
          className="composer-attach"
          onClick={() => setLocMenu((v) => !v)}
          aria-label={t("location.share_current")}
          title={t("location.share_current")}
        >
          <MapPin size={17} aria-hidden="true" />
        </button>
        {locMenu && (
          <div className="location-menu">
            <button
              className="location-menu-item"
              onClick={() => {
                setLocMenu(false);
                onSendLocation();
              }}
            >
              {t("location.share_current")}
            </button>
            <div className="location-menu-caption">{t("location.share_live")}</div>
            {LIVE_CHOICES.map((c) => (
              <button
                key={c.key}
                className="location-menu-item"
                onClick={() => {
                  setLocMenu(false);
                  onStartLiveLocation(c.ms);
                }}
              >
                {t(c.key)}
              </button>
            ))}
          </div>
        )}
      </div>
      <textarea
        className="composer-input"
        placeholder={t("composer.placeholder")}
        rows={1}
        value={text}
        onChange={(e) => handleChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            submit();
          }
        }}
      />
      <button className="composer-send" onClick={submit} disabled={!text.trim()} aria-label={t("common.send")}>
        ➤
      </button>
    </div>
  );
}
