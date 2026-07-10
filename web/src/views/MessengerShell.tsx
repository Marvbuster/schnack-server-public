// Messenger-Shell: 2-Spalten-Layout (Sidebar + Content). Lädt Profil + Chatliste,
// verdrahtet die Socket-Events und räumt bei Logout/Unmount alles ab.
import { useEffect, useState } from "react";
import { API_URL } from "../config";
import { registerSocketEvents } from "../socket/events";
import { useAuthStore } from "../store/authStore";
import { useChatStore } from "../store/chatStore";
import { usePresenceStore } from "../store/presenceStore";
import Avatar from "./components/Avatar";
import ChatListView from "./ChatListView";
import ContactsView from "./ContactsView";
import ConversationView from "./ConversationView";

type Tab = "chats" | "contacts";

export default function MessengerShell() {
  const user = useAuthStore((s) => s.user);
  const loadMe = useAuthStore((s) => s.loadMe);
  const logout = useAuthStore((s) => s.logout);
  const loadConversations = useChatStore((s) => s.loadConversations);
  const activeId = useChatStore((s) => s.activeId);

  const [tab, setTab] = useState<Tab>("chats");

  // Server-Badge (Parität zu den Apps): dezenter Host des verbundenen Servers.
  const serverHost = (() => {
    // Leerer API_URL (same-origin-PROD) ⇒ Host der aktuellen Origin anzeigen.
    const base = API_URL || window.location.origin;
    try {
      return new URL(base).host;
    } catch {
      return base;
    }
  })();

  useEffect(() => {
    void loadMe();
    void loadConversations();
    const teardown = registerSocketEvents();
    return () => {
      teardown();
      useChatStore.getState().reset();
      usePresenceStore.getState().reset();
    };
  }, [loadMe, loadConversations]);

  return (
    <div className="shell-root">
      <aside className="shell-sidebar">
        <div className="shell-header">
          <span className="shell-brand">Schnack</span>
          <span className="shell-server" title={serverHost}>{serverHost}</span>
        </div>
        <div className="shell-tabs">
          <button
            className={`shell-tab${tab === "chats" ? " active" : ""}`}
            onClick={() => setTab("chats")}
          >
            Chats
          </button>
          <button
            className={`shell-tab${tab === "contacts" ? " active" : ""}`}
            onClick={() => setTab("contacts")}
          >
            Kontakte
          </button>
        </div>
        <div className="shell-scroll">
          {tab === "chats" ? <ChatListView /> : <ContactsView />}
        </div>
        <div className="shell-footer">
          <div className="shell-me">
            <Avatar name={user?.name ?? "?"} url={user?.avatarUrl} size={32} />
            <span className="shell-me-name">{user?.name ?? "Angemeldet"}</span>
          </div>
          <button className="btn-ghost" onClick={() => void logout()}>
            Abmelden
          </button>
        </div>
      </aside>
      <main className="shell-content">
        {activeId ? (
          user ? (
            <ConversationView conversationId={activeId} />
          ) : (
            // /me noch nicht aufgelöst: Message-Load gaten, sonst würden Nachrichten mit
            // myId="" als isMine=false attributiert und im No-Clobber-Cache fixiert.
            <div className="shell-empty">Lade Profil …</div>
          )
        ) : (
          <div className="shell-empty">Wähle einen Chat.</div>
        )}
      </main>
    </div>
  );
}
