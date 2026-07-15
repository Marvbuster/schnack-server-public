// Eine Nachrichten-Bubble. Eigene rechts, fremde links (in Gruppen mit Absendername).
// System-/Call-Log-Messages (contentType "system") rendern ZENTRIERT ohne Sprechblase.
// Medien werden (falls vorhanden) entschlüsselt via <MediaView> angezeigt.
import { Phone, Video } from "lucide-react";
import { useI18n } from "../../i18n";
import {
  callLogDisplay,
  callLogLineText,
  type ChatMessage,
  displayText,
  tickState,
} from "../../store/chatHelpers";
import { formatTime } from "../format";
import LocationBubble from "./LocationBubble";
import MediaView from "./MediaView";

interface Props {
  msg: ChatMessage;
  showSender: boolean; // Gruppen: Absendername über fremden Bubbles
  senderName?: string;
}

// Status-Häkchen im iOS-Stil (MessageStatusView.swift): Uhr = wird gesendet,
// 1 Haken (grau) = gesendet, Doppelhaken (weiß) = zugestellt, Doppelhaken (gold) = gelesen.
// SVG statt Text-„✓" → konsistentes Rendering (das alte ✓ kam als dunkle Emoji-Glyphe).
function CheckGlyph() {
  return (
    <svg viewBox="0 0 16 12" width="15" height="11" fill="none" aria-hidden="true">
      <path d="M1.5 6.5 5 10 14 1.5" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
function DoubleCheckGlyph() {
  return (
    <svg viewBox="0 0 20 12" width="19" height="11" fill="none" aria-hidden="true">
      <path d="M1.5 6.5 4.8 9.9 11.5 2" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M8 6.6 10.8 9.9 18.5 1.6" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
function ClockGlyph() {
  return (
    <svg viewBox="0 0 14 14" width="12" height="12" fill="none" aria-hidden="true">
      <circle cx="7" cy="7" r="5.6" stroke="currentColor" strokeWidth="1.4" />
      <path d="M7 3.8V7l2.1 1.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function TickIcon({ msg }: { msg: ChatMessage }) {
  if (!msg.isMine) return null;
  if (msg.pending) return <span className="tick tick-sending"><ClockGlyph /></span>;
  const t = tickState(msg);
  if (t === "none") return null;
  if (t === "sent") return <span className="tick tick-sent"><CheckGlyph /></span>;
  return (
    <span className={t === "read" ? "tick tick-read" : "tick tick-delivered"}>
      <DoubleCheckGlyph />
    </span>
  );
}

export default function MessageBubble({ msg, showSender, senderName }: Props) {
  const { t } = useI18n();
  // Call-Log (specs/video-calls.md §15.4): zentrierte Zeile „[Icon] [Text][ · m:ss] · HH:mm",
  // Richtung aus isMine (senderId == callerId). Keine Sprechblase, keine Ticks.
  // Icon: Lucide Phone/Video (kein Emoji), getönt in der Akzentfarbe (CSS .call-log-icon).
  if (msg.body.kind === "call") {
    const line = callLogDisplay(msg.body.info, msg.isMine);
    const CallIcon = line.media === "video" ? Video : Phone;
    return (
      <div className="system-row">
        <div className="system-bubble call-log">
          <CallIcon className="call-log-icon" size={15} aria-hidden="true" />
          {`${callLogLineText(line, t(line.callKey))} · ${formatTime(msg.createdAt)}`}
        </div>
      </div>
    );
  }
  // Generische System-Message (Fallback, §15.4): zentrierter Klartext.
  if (msg.body.kind === "system") {
    return (
      <div className="system-row">
        <div className="system-bubble">{msg.body.text}</div>
      </div>
    );
  }
  const side = msg.isMine ? "mine" : "theirs";
  // Standort (location-sharing.md §4): Karten-Bubble statt Text, normale Meta-Zeile darunter.
  const loc = msg.body.kind === "location" ? msg.body.loc : null;
  // Anzeige-Text aus dem sprach-neutralen Sentinel — erst hier lokalisiert (Sprachwechsel greift
  // sofort). Bei Medien den Typ-Platzhalter NICHT als Bubble-Text zeigen (MediaView rendert ihn) —
  // nur eine echte Caption (`literal`). Reine Text-Nachrichten: Klartext bzw. „🔒"-Fallback.
  const disp = displayText(msg);
  const bodyText =
    loc !== null
      ? ""
      : "literal" in disp
        ? disp.literal
        : "key" in disp
          ? msg.hasMedia
            ? ""
            : t(disp.key)
          : "";
  return (
    <div className={`bubble-row ${side}`}>
      <div className={`bubble ${side}${msg.failed ? " failed" : ""}${loc ? " location" : ""}`}>
        {showSender && senderName && <div className="bubble-sender">{senderName}</div>}
        {msg.hasMedia && <MediaView msg={msg} />}
        {loc && <LocationBubble loc={loc} messageId={msg.id} senderId={msg.senderId} />}
        {bodyText && <div className="bubble-text">{bodyText}</div>}
        <div className="bubble-meta">
          {msg.failed && <span className="bubble-failed">{t("conversation.not_sent")}</span>}
          <span className="bubble-time">{formatTime(msg.createdAt)}</span>
          <TickIcon msg={msg} />
        </div>
      </div>
    </div>
  );
}
