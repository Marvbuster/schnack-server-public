// Conversation-View: History (Scroll-Pagination nach oben), Bubbles, Typing, Composer.
import { useEffect, useMemo, useRef } from "react";
import { emit } from "../socket/socketClient";
import { useAuthStore } from "../store/authStore";
import { useChatStore } from "../store/chatStore";
import { usePresenceStore } from "../store/presenceStore";
import Avatar from "./components/Avatar";
import Composer from "./components/Composer";
import MessageBubble from "./components/MessageBubble";
import { conversationAvatar, conversationTitle, otherParticipant } from "./format";

export default function ConversationView({ conversationId }: { conversationId: string }) {
  const myId = useAuthStore((s) => s.user?.id ?? "");
  const conv = useChatStore((s) => s.conversations.find((c) => c.id === conversationId));
  const messages = useChatStore((s) => s.messages[conversationId]);
  const pagination = useChatStore((s) => s.pagination[conversationId]);
  const loadMore = useChatStore((s) => s.loadMore);
  const sendText = useChatStore((s) => s.sendText);
  const sendMedia = useChatStore((s) => s.sendMedia);
  const typing = usePresenceStore((s) => s.typing[conversationId]);
  const online = usePresenceStore((s) => s.online);

  const scrollRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const prevLenRef = useRef(0);

  const isGroup = conv?.type === "GROUP";
  const nameById = useMemo(() => {
    const m = new Map<string, string>();
    conv?.participants.forEach((p) => m.set(p.id, p.name));
    return m;
  }, [conv]);

  // Auto-Scroll ans Ende bei neuen (unten angehängten) Nachrichten.
  useEffect(() => {
    const len = messages?.length ?? 0;
    const container = scrollRef.current;
    if (!container) return;
    const nearBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight < 200;
    if (len > prevLenRef.current && (nearBottom || messages?.[len - 1]?.isMine)) {
      bottomRef.current?.scrollIntoView({ block: "end" });
    }
    prevLenRef.current = len;
  }, [messages]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el || !pagination) return;
    if (el.scrollTop < 80 && pagination.hasMore && !pagination.loading) {
      void loadMore(conversationId);
    }
  };

  if (!conv) return <div className="conv-empty">Chat nicht gefunden.</div>;

  const title = conversationTitle(conv, myId);
  const { url } = conversationAvatar(conv, myId);
  const other = isGroup ? null : otherParticipant(conv, myId);
  const headerOnline = other ? online.has(other.id) : undefined;

  const typingNames = Array.from(typing ?? [])
    .filter((id) => id !== myId)
    .map((id) => nameById.get(id) ?? "Jemand");
  const typingText =
    typingNames.length === 0
      ? ""
      : typingNames.length === 1
        ? `${typingNames[0]} schreibt…`
        : "Mehrere schreiben…";

  return (
    <div className="conv-root">
      <header className="conv-header">
        <Avatar name={title} url={url} size={38} online={headerOnline} />
        <div className="conv-header-main">
          <span className="conv-header-title">{title}</span>
          <span className="conv-header-sub">
            {typingText ||
              (isGroup
                ? `${conv.participants.length} Mitglieder`
                : headerOnline
                  ? "online"
                  : "")}
          </span>
        </div>
      </header>

      <div className="conv-scroll" ref={scrollRef} onScroll={onScroll}>
        {pagination?.hasMore && (
          <div className="conv-loadmore">
            <button className="btn-ghost" onClick={() => void loadMore(conversationId)}>
              Ältere Nachrichten laden
            </button>
          </div>
        )}
        {(messages ?? []).map((m, i, arr) => {
          const prev = arr[i - 1];
          const showSender = isGroup && !m.isMine && prev?.senderId !== m.senderId;
          return (
            <MessageBubble
              key={m.id}
              msg={m}
              showSender={showSender}
              senderName={nameById.get(m.senderId)}
            />
          );
        })}
        {typingText && <div className="typing-indicator">{typingText}</div>}
        <div ref={bottomRef} />
      </div>

      <Composer
        onSend={(text) => void sendText(conversationId, text)}
        onSendMedia={(file) => void sendMedia(conversationId, file)}
        onTyping={(isTyping) =>
          emit(isTyping ? "typing:start" : "typing:stop", { conversationId })
        }
      />
    </div>
  );
}
