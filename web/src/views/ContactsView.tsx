// Kontakte-Ansicht (nur Anzeige im MVP). Lädt GET /api/contacts.
import { useEffect, useState } from "react";
import { listContacts } from "../api/contacts";
import type { ContactEntryDTO } from "../api/types";
import { usePresenceStore } from "../store/presenceStore";
import Avatar from "./components/Avatar";

export default function ContactsView() {
  const [contacts, setContacts] = useState<ContactEntryDTO[] | null>(null);
  const [error, setError] = useState(false);
  const online = usePresenceStore((s) => s.online);

  useEffect(() => {
    let alive = true;
    listContacts()
      .then((c) => {
        if (alive) setContacts(c);
      })
      .catch(() => {
        if (alive) setError(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  if (error) return <div className="list-empty">Kontakte konnten nicht geladen werden.</div>;
  if (!contacts) return <div className="list-empty">Lade Kontakte…</div>;
  if (contacts.length === 0) return <div className="list-empty">Keine Kontakte.</div>;

  return (
    <ul className="contact-list">
      {contacts.map((c) => {
        const name = c.nickname ?? c.user.name;
        return (
          <li key={c.id} className="contact-row">
            <Avatar name={name} url={c.user.avatarUrl} online={online.has(c.user.id)} />
            <div className="contact-row-main">
              <span className="contact-row-name">{name}</span>
              <span className="contact-row-sub">{c.user.statusText ?? c.user.email}</span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
