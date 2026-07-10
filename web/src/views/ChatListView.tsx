// Chatliste (MRU + Unread). Preview aus zuletzt bekannter entschlüsselter Nachricht,
// sonst „🔒 Nachricht" (die Liste liefert keinen senderIdentityKey, §5.8).
import { useChatStore } from "../store/chatStore";
import { usePresenceStore } from "../store/presenceStore";
import { useAuthStore } from "../store/authStore";
import { conversationAvatar, conversationTitle, formatListTime, otherParticipant } from "./format";
import Avatar from "./components/Avatar";

export default function ChatListView() {
  const conversations = useChatStore((s) => s.conversations);
  const messages = useChatStore((s) => s.messages);
  const previews = useChatStore((s) => s.previews);
  const activeId = useChatStore((s) => s.activeId);
  const open = useChatStore((s) => s.openConversation);
  const loading = useChatStore((s) => s.loadingList);
  const online = usePresenceStore((s) => s.online);
  const myId = useAuthStore((s) => s.user?.id ?? "");

  if (loading && conversations.length === 0) {
    return <div className="list-empty">Lade Chats…</div>;
  }
  if (conversations.length === 0) {
    return <div className="list-empty">Noch keine Chats.</div>;
  }

  return (
    <ul className="chat-list">
      {conversations.map((c) => {
        const { url, name } = conversationAvatar(c, myId);
        const title = conversationTitle(c, myId);
        const convMsgs = messages[c.id];
        const last = convMsgs && convMsgs.length > 0 ? convMsgs[convMsgs.length - 1] : undefined;
        const preview = last
          ? last.text
          : (previews[c.id] ?? (c.lastMessageAt ? "🔒 Nachricht" : ""));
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
