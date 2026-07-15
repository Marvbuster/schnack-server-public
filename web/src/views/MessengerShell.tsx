// Messenger-Shell: 2-Spalten-Layout (Sidebar + Content). Lädt Profil + Chatliste,
// verdrahtet die Socket-Events und räumt bei Logout/Unmount alles ab.
import { useEffect, useState } from "react";
import { registerCallEvents } from "../call/callEvents";
import { useCallStore } from "../call/callStore";
import { API_URL } from "../config";
import { LanguageSwitcher, useI18n } from "../i18n";
import { teardownLiveShare } from "../location/liveShare";
import { registerSocketEvents } from "../socket/events";
import { useAuthStore } from "../store/authStore";
import { useChatStore } from "../store/chatStore";
import { useLiveLocationStore } from "../store/liveLocationStore";
import { usePresenceStore } from "../store/presenceStore";
import Avatar from "./components/Avatar";
import CallOverlay from "./components/CallOverlay";
import ChatListView from "./ChatListView";
import ContactsView from "./ContactsView";
import ConversationView from "./ConversationView";

type Tab = "chats" | "contacts";

export default function MessengerShell() {
  const { t } = useI18n();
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
    const teardownCalls = registerCallEvents();
    // Feature-Probe: 503 = Server ohne coturn → Call-Buttons bleiben ausgeblendet.
    void useCallStore.getState().checkAvailability();
    return () => {
      teardown();
      teardownCalls();
      teardownLiveShare(); // laufenden Live-Standort-Share stoppen (Ortung aus)
      useChatStore.getState().reset();
      usePresenceStore.getState().reset();
      useLiveLocationStore.getState().reset();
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
            {t("shell.tab_chats")}
          </button>
          <button
            className={`shell-tab${tab === "contacts" ? " active" : ""}`}
            onClick={() => setTab("contacts")}
          >
            {t("shell.tab_contacts")}
          </button>
        </div>
        <div className="shell-scroll">
          {tab === "chats" ? <ChatListView /> : <ContactsView />}
        </div>
        <div className="shell-footer">
          <div className="shell-me">
            <Avatar name={user?.name ?? "?"} url={user?.avatarUrl} size={32} />
            <span className="shell-me-name">{user?.name ?? t("shell.me_fallback")}</span>
          </div>
          <LanguageSwitcher className="lang-switcher shell-lang" />
          <button className="btn-ghost" onClick={() => void logout()}>
            {t("shell.logout")}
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
            <div className="shell-empty">{t("shell.loading_profile")}</div>
          )
        ) : (
          <div className="shell-empty">{t("shell.content_empty")}</div>
        )}
      </main>
      <CallOverlay />
    </div>
  );
}
