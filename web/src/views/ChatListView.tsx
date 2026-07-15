// Chatliste (MRU + Unread). Preview aus zuletzt bekannter entschlüsselter Nachricht,
// sonst „🔒 Nachricht" (die Liste liefert keinen senderIdentityKey, §5.8).
import { Phone, Video } from "lucide-react";
import { useI18n } from "../i18n";
import {
  callLogDisplay,
  callLogLineText,
  displayText,
  parseCallLog,
  parseLocation,
} from "../store/chatHelpers";
import { useChatStore } from "../store/chatStore";
import { usePresenceStore } from "../store/presenceStore";
import { useAuthStore } from "../store/authStore";
import {
  conversationAvatar,
  conversationTitle,
  formatListTime,
  formatTime,
  otherParticipant,
} from "./format";
import Avatar from "./components/Avatar";

export default function ChatListView() {
  const { t } = useI18n();
  const conversations = useChatStore((s) => s.conversations);
  const messages = useChatStore((s) => s.messages);
  const previews = useChatStore((s) => s.previews);
  const activeId = useChatStore((s) => s.activeId);
  const open = useChatStore((s) => s.openConversation);
  const loading = useChatStore((s) => s.loadingList);
  const online = usePresenceStore((s) => s.online);
  const myId = useAuthStore((s) => s.user?.id ?? "");

  if (loading && conversations.length === 0) {
    return <div className="list-empty">{t("chatList.loading")}</div>;
  }
  if (conversations.length === 0) {
    return <div className="list-empty">{t("chatList.empty")}</div>;
  }

  return (
    <ul className="chat-list">
      {conversations.map((c) => {
        const { url, name } = conversationAvatar(c, myId);
        const title = conversationTitle(c, myId);
        const convMsgs = messages[c.id];
        const last = convMsgs && convMsgs.length > 0 ? convMsgs[convMsgs.length - 1] : undefined;
        // Vorschau aus dem sprach-neutralen Sentinel der letzten Nachricht — erst hier lokalisiert
        // (Media-Platzhalter/„🔒"/Call-Logs schlagen bei Sprachwechsel sofort durch). Ohne lokale
        // Nachricht: Call-Log direkt aus lastMessagePreview (Klartext-JSON, §15.4 — Richtung aus
        // lastMessageSenderId), sonst Hintergrund-Vorschau (Klartext) bzw. „🔒"-Fallback.
        // Call-Log: Lucide-Icon (Phone/Video, kein Emoji) + Text.
        const lastDisp = last ? displayText(last) : null;
        const previewCall = lastDisp ? null : parseCallLog(c.lastMessagePreview);
        const callLine =
          lastDisp && !("literal" in lastDisp) && !("key" in lastDisp)
            ? lastDisp
            : previewCall
              ? callLogDisplay(previewCall, c.lastMessageSenderId === myId)
              : null;
        const CallIcon = callLine ? (callLine.media === "video" ? Video : Phone) : null;
        // Call-Log-Zeile inkl. Uhrzeit (HH:mm) — Zeitquelle: lokale Nachricht, sonst
        // lastMessageAt der Conversation.
        const callTime = last?.createdAt ?? c.lastMessageAt;
        // Hintergrund-Vorschau (Klartext): Standort-JSON NIE roh zeigen — generischer
        // Platzhaltertext (§4, Renderzeit-Lokalisierung; Koordinaten bleiben unsichtbar).
        const bgPreview = previews[c.id];
        const bgLocation = bgPreview ? parseLocation(bgPreview) : null;
        const preview = callLine ? (
          <>
            {CallIcon && <CallIcon className="call-log-icon" size={14} aria-hidden="true" />}
            {callLogLineText(callLine, t(callLine.callKey))}
            {callTime ? ` · ${formatTime(callTime)}` : ""}
          </>
        ) : lastDisp ? (
          "literal" in lastDisp ? lastDisp.literal : "key" in lastDisp ? t(lastDisp.key) : ""
        ) : bgLocation ? (
          t(bgLocation.live ? "location.preview_live" : "location.preview")
        ) : (
          (bgPreview ?? (c.lastMessageAt ? t("chatList.preview_locked") : ""))
        );
        const other = c.type === "GROUP" ? null : otherParticipant(c, myId);
        const isOnline = other ? online.has(other.id) : undefined;
        return (
          <li
            key={c.id}
            className={`chat-row${c.id === activeId ? " active" : ""}`}
            onClick={() => void open(c.id)}
          >
            <Avatar name={name} url={url} online={isOnline} />
            <div className="chat-row-main">
              <div className="chat-row-top">
                <span className="chat-row-name">{title}</span>
                <span className="chat-row-time">{formatListTime(c.lastMessageAt)}</span>
              </div>
              <div className="chat-row-bottom">
                <span className="chat-row-preview">{preview}</span>
                {c.unreadCount > 0 && <span className="unread-badge">{c.unreadCount}</span>}
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
