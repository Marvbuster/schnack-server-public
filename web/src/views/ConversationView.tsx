// Conversation-View: History (Scroll-Pagination nach oben), Bubbles, Typing, Composer.
import { useEffect, useMemo, useRef, useState } from "react";
import { useCallStore } from "../call/callStore";
import { useI18n } from "../i18n";
import type { MessageKey } from "../i18n";
import { sendCurrentLocation, startLiveShare } from "../location/liveShare";
import { emit } from "../socket/socketClient";
import { useAuthStore } from "../store/authStore";
import { useChatStore } from "../store/chatStore";
import { usePresenceStore } from "../store/presenceStore";
import Avatar from "./components/Avatar";
import Composer from "./components/Composer";
import MessageBubble from "./components/MessageBubble";
import { conversationAvatar, conversationTitle, otherParticipant } from "./format";

export default function ConversationView({ conversationId }: { conversationId: string }) {
  const { t, plural } = useI18n();
  const myId = useAuthStore((s) => s.user?.id ?? "");
  const conv = useChatStore((s) => s.conversations.find((c) => c.id === conversationId));
  const messages = useChatStore((s) => s.messages[conversationId]);
  const pagination = useChatStore((s) => s.pagination[conversationId]);
  const loadMore = useChatStore((s) => s.loadMore);
  const sendText = useChatStore((s) => s.sendText);
  const sendMedia = useChatStore((s) => s.sendMedia);
  const typing = usePresenceStore((s) => s.typing[conversationId]);
  const online = usePresenceStore((s) => s.online);
  const callAvailable = useCallStore((s) => s.available);
  const callPhase = useCallStore((s) => s.phase);
  const startCall = useCallStore((s) => s.startCall);

  const scrollRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const prevLenRef = useRef(0);

  // Standort-Fehler als Inline-Pille (kein window.alert): auto-verwirft nach kurzer Zeit.
  const [locError, setLocError] = useState<MessageKey | null>(null);
  useEffect(() => {
    if (!locError) return;
    const timer = setTimeout(() => setLocError(null), 4000);
    return () => clearTimeout(timer);
  }, [locError]);
  // Geolocation OK, aber Send/Netz scheiterte (liveShare wirft „send failed") → generisch;
  // GeolocationPositionError (Permission/Timeout) → Permission-Hinweis (location-sharing.md §5).
  const showLocationError = (e: unknown) =>
    setLocError(
      typeof GeolocationPositionError !== "undefined" && e instanceof GeolocationPositionError
        ? "location.permission_denied"
        : "location.send_error",
    );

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

  if (!conv) return <div className="conv-empty">{t("conversation.not_found")}</div>;

  const title = conversationTitle(conv, myId);
  const { url } = conversationAvatar(conv, myId);
  const other = isGroup ? null : otherParticipant(conv, myId);
  const headerOnline = other ? online.has(other.id) : undefined;

  const typingNames = Array.from(typing ?? [])
    .filter((id) => id !== myId)
    .map((id) => nameById.get(id) ?? t("conversation.typing_someone"));
  // Kein „if count === 1": CLDR-Plural wählt one/other (FR-korrekt). 0 = niemand tippt → leer.
  const typingText =
    typingNames.length === 0
      ? ""
      : plural("conversation.typing", typingNames.length, { name: typingNames[0] ?? "" });

  return (
    <div className="conv-root">
      <header className="conv-header">
        <Avatar name={title} url={url} size={38} online={headerOnline} />
        <div className="conv-header-main">
          <span className="conv-header-title">{title}</span>
          <span className="conv-header-sub">
            {typingText ||
              (isGroup
                ? plural("conversation.members", conv.participants.length)
                : headerOnline
                  ? t("conversation.header_online")
                  : "")}
          </span>
        </div>
        {/* 1:1-Anrufe: nur DIRECT-Conversations, nur wenn der Server TURN konfiguriert hat. */}
        {!isGroup && other && callAvailable === true && (
          <div className="conv-call-actions">
            <button
              className="btn-ghost conv-call-btn"
              title={t("call.start_audio")}
              disabled={callPhase !== "idle"}
              onClick={() => void startCall(conversationId, other.id, "audio")}
            >
              <svg viewBox="0 0 24 24" width="19" height="19" fill="currentColor" aria-hidden="true">
                <path d="M6.6 10.9c1.4 2.8 3.7 5.1 6.5 6.5l2.2-2.2c.3-.3.7-.4 1-.3 1.1.4 2.4.6 3.7.6.6 0 1 .5 1 1V20c0 .6-.4 1-1 1C10.6 21 3 13.4 3 4c0-.6.4-1 1-1h3.5c.6 0 1 .4 1 1 0 1.3.2 2.5.6 3.7.1.4 0 .8-.3 1l-2.2 2.2z" />
              </svg>
            </button>
            <button
              className="btn-ghost conv-call-btn"
              title={t("call.start_video")}
              disabled={callPhase !== "idle"}
              onClick={() => void startCall(conversationId, other.id, "video")}
            >
              <svg viewBox="0 0 24 24" width="19" height="19" fill="currentColor" aria-hidden="true">
                <path d="M4 7a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7z" />
                <path d="M17 10l3.1-2.2c.6-.4 1.4 0 1.4.8v6.8c0 .8-.8 1.2-1.4.8L17 14v-4z" />
              </svg>
            </button>
          </div>
        )}
      </header>

      <div className="conv-scroll" ref={scrollRef} onScroll={onScroll}>
        {pagination?.hasMore && (
          <div className="conv-loadmore">
            <button className="btn-ghost" onClick={() => void loadMore(conversationId)}>
              {t("conversation.load_older")}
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

      {locError && (
        <div className="conv-error-pill" role="alert" onClick={() => setLocError(null)}>
          {t(locError)}
        </div>
      )}

      <Composer
        onSend={(text) => void sendText(conversationId, text)}
        onSendMedia={(file) => void sendMedia(conversationId, file)}
        // Standort (location-sharing.md §5): Permission verweigert/Geolocation-Fehler →
        // Aktion mit Hinweis abbrechen, es wurde NICHTS gesendet. Send-/Netz-Fehler → generisch.
        onSendLocation={() => void sendCurrentLocation(conversationId).catch(showLocationError)}
        onStartLiveLocation={(durationMs) =>
          void startLiveShare(conversationId, durationMs).catch(showLocationError)
        }
        onTyping={(isTyping) =>
          emit(isTyping ? "typing:start" : "typing:stop", { conversationId })
        }
      />
    </div>
  );
}
