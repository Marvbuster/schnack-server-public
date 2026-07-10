// Eine Nachrichten-Bubble. Eigene rechts, fremde links (in Gruppen mit Absendername).
// Medien werden (falls vorhanden) entschlüsselt via <MediaView> angezeigt.
import { type ChatMessage, mediaPlaceholder, tickState } from "../../store/chatHelpers";
import { formatTime } from "../format";
import MediaView from "./MediaView";

interface Props {
  msg: ChatMessage;
  showSender: boolean; // Gruppen: Absendername über fremden Bubbles
  senderName?: string;
}

function TickIcon({ msg }: { msg: ChatMessage }) {
  const t = tickState(msg);
  if (t === "none") return null;
  const cls = t === "read" ? "tick tick-read" : "tick";
  return <span className={cls}>{t === "sent" ? "✓" : "✓✓"}</span>;
}

export default function MessageBubble({ msg, showSender, senderName }: Props) {
  const side = msg.isMine ? "mine" : "theirs";
  const placeholder = mediaPlaceholder(msg.type);
  // Bei Medien: Text nur zeigen, wenn es eine echte Caption ist (≠ Platzhalter).
  const bodyText = msg.hasMedia ? (msg.text !== placeholder ? msg.text : "") : msg.text;
  return (
    <div className={`bubble-row ${side}`}>
      <div className={`bubble ${side}${msg.failed ? " failed" : ""}`}>
        {showSender && senderName && <div className="bubble-sender">{senderName}</div>}
        {msg.hasMedia && <MediaView msg={msg} />}
        {bodyText && <div className="bubble-text">{bodyText}</div>}
        <div className="bubble-meta">
          {msg.failed && <span className="bubble-failed">Nicht gesendet</span>}
          <span className="bubble-time">{formatTime(msg.createdAt)}</span>
          <TickIcon msg={msg} />
        </div>
      </div>
    </div>
  );
}
