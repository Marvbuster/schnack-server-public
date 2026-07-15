// Standort-Bubble (specs/location-sharing.md §4) — Web-Pendant zu iOS LocationBubbleView:
// Leaflet-Mini-Karte (OSM-Tiles, key-frei) mit Pin, optionales Label, Tap → OpenStreetMap
// in neuem Tab. Live-Share: Pin folgt den Ticks aus dem liveLocationStore, Live-Badge +
// „· HH:mm" + Restlaufzeit; nach stopped-Tick oder Ablauf von expiresAt (Client-Backstop,
// §3.5) friert die Karte ein („Live-Standort beendet"). Beim Sender eines AKTIVEN Shares:
// prominenter „Teilen beenden"-Button. Tiles laden erst beim Rendern der Bubble (§6).
import * as L from "leaflet";
import "leaflet/dist/leaflet.css";
import { useEffect, useRef, useState } from "react";
import { useI18n } from "../../i18n";
import type { MessageKey, MessageParams } from "../../i18n";
import { stopLiveShare } from "../../location/liveShare";
import type { LocationContent } from "../../store/chatHelpers";
import { useLiveLocationStore } from "../../store/liveLocationStore";
import { formatTime } from "../format";

interface Props {
  loc: LocationContent; // §2-Body (Startposition bei live:true)
  messageId: string; // Schlüssel für Live-Ticks im Store
  senderId: string; // nur Ticks des Original-Senders bewegen den Pin (§3.5)
}

/** Pin als Leaflet-divIcon (inline SVG, Akzentfarbe) — keine Asset-Pfad-Abhängigkeit. */
const PIN_ICON = L.divIcon({
  className: "location-pin",
  html:
    '<svg viewBox="0 0 24 24" width="34" height="34" fill="none" aria-hidden="true">' +
    '<circle cx="12" cy="12" r="11" fill="rgba(31,168,142,0.25)"/>' +
    '<path d="M12 4a5.4 5.4 0 0 0-5.4 5.4c0 3.9 5.4 10 5.4 10s5.4-6.1 5.4-10A5.4 5.4 0 0 0 12 4z" fill="#1fa88e" stroke="#fff" stroke-width="1.2"/>' +
    '<circle cx="12" cy="9.4" r="2" fill="#fff"/>' +
    "</svg>",
  iconSize: [34, 34],
  iconAnchor: [17, 26],
});

/** Formatierte Restlaufzeit („42 min" / „7 h 59 min") — identisch zur iOS-Logik, lokalisiert. */
function remainingText(
  expiresAt: number,
  now: number,
  t: (key: MessageKey, params?: MessageParams) => string,
): string {
  const remaining = Math.max(0, Math.floor((expiresAt - now) / 1000));
  const hours = Math.floor(remaining / 3600);
  const minutes = Math.floor((remaining % 3600) / 60);
  if (hours > 0) return t("location.remaining_hm", { h: hours, m: minutes });
  if (minutes > 0) return t("location.remaining_m", { m: minutes });
  return t("location.remaining_lt_min");
}

export default function LocationBubble({ loc, messageId, senderId }: Props) {
  const { t } = useI18n();
  // Letzter Live-Tick — nur vom Original-Sender (§3.5), sonst Startposition aus §2.
  const entry = useLiveLocationStore((s) => s.entries[messageId]);
  const myShare = useLiveLocationStore((s) => s.myShare);
  const live = entry && entry.fromUserId === senderId ? entry : null;
  const lat = loc.live && live ? live.lat : loc.lat;
  const lng = loc.live && live ? live.lng : loc.lng;

  // Sekunden-Ticker nur solange der Live-Share sichtbar läuft (Countdown + Backstop).
  const [now, setNow] = useState(() => Date.now());
  const ended =
    loc.live &&
    (live?.stopped === true || (loc.expiresAt !== null ? now >= loc.expiresAt : true));
  useEffect(() => {
    if (!loc.live || ended) return;
    const iv = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(iv);
  }, [loc.live, ended]);

  // Leaflet-Karte: einmal mounten, bei Tick-Bewegung Pin + Kamera nachziehen.
  const mapDivRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markerRef = useRef<L.Marker | null>(null);
  useEffect(() => {
    const el = mapDivRef.current;
    if (!el || mapRef.current) return;
    const map = L.map(el, {
      zoomControl: false,
      dragging: false,
      scrollWheelZoom: false,
      doubleClickZoom: false,
      boxZoom: false,
      keyboard: false,
      touchZoom: false,
      attributionControl: true,
    }).setView([lat, lng], 15);
    map.attributionControl.setPrefix("");
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: "&copy; OpenStreetMap",
    }).addTo(map);
    markerRef.current = L.marker([lat, lng], { icon: PIN_ICON, interactive: false }).addTo(map);
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
    };
    // Init nur einmal — Bewegung übernimmt der Effekt darunter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    markerRef.current?.setLatLng([lat, lng]);
    mapRef.current?.panTo([lat, lng], { animate: true });
  }, [lat, lng]);

  // Tap → OpenStreetMap in neuem Tab (§4, Web-Variante der nativen Karten-App).
  const openMap = () => {
    const url = `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=16/${lat}/${lng}`;
    window.open(url, "_blank", "noopener,noreferrer");
  };

  const isMyActiveShare = !ended && loc.live && myShare?.messageId === messageId;

  return (
    <div className="location-bubble">
      <div
        className="location-map-wrap"
        role="button"
        tabIndex={0}
        aria-label={t(loc.live ? "location.preview_live" : "location.preview")}
        title={t(loc.live ? "location.preview_live" : "location.preview")}
        onClick={openMap}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") openMap();
        }}
      >
        <div ref={mapDivRef} className="location-map" />
        {/* Klick-Fänger über der (interaktionslosen) Karte — Tap öffnet die große Karte. */}
        <div className="location-map-hit" />
      </div>

      {loc.label && <div className="location-label">{loc.label}</div>}

      {loc.live &&
        (ended ? (
          <div className="location-live-ended">{t("location.live_ended")}</div>
        ) : (
          <div className="location-live-footer">
            <div className="location-live-row">
              <span className="location-live-dot" aria-hidden="true" />
              <span className="location-live-badge">{t("location.live_badge")}</span>
              {loc.expiresAt !== null && (
                <span className="location-live-until">
                  {` · ${formatTime(new Date(loc.expiresAt).toISOString())} · `}
                  {t("location.live_remaining", { time: remainingText(loc.expiresAt, now, t) })}
                </span>
              )}
            </div>
            {isMyActiveShare && (
              <button className="location-stop-btn" onClick={() => void stopLiveShare()}>
                {t("location.stop_sharing")}
              </button>
            )}
          </div>
        ))}
    </div>
  );
}
