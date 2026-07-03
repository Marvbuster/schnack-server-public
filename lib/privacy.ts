// Zentrale Presence-Maskierung (Spec: delivered-and-settings-enforcement §B2).
//
// Privacy-Enforcement gehört auf den Server, nicht in den Client: überall wo
// fremde User mit `isOnline`/`lastSeen` ausgeliefert werden, wird die Sichtbarkeit
// anhand der UserSettings maskiert. Fehlende Settings-Row == Schema-Defaults (alle
// Felder `true`) → alles sichtbar.
//
// Konvention der Aufrufer: das übergebene User-Objekt enthält eine optionale
// `settings`-Relation mit `showOnlineStatus`/`showLastSeen`. Diese wird beim
// Maskieren ENTFERNT und NIE mit ausgeliefert.

export interface MaskableUser {
  isOnline?: boolean | null;
  lastSeen?: Date | string | null;
  settings?: { showOnlineStatus?: boolean; showLastSeen?: boolean } | null;
  [key: string]: unknown;
}

/**
 * Maskiert `isOnline`/`lastSeen` gemäß den mit-selektierten Settings und strippt
 * das `settings`-Feld. Nur bereits vorhandene Felder werden überschrieben — die
 * Response-Form bleibt unverändert (ein Aufrufer der `lastSeen` gar nicht
 * selektiert, bekommt auch keins hinzugefügt).
 *
 * - `showOnlineStatus === false` → `isOnline: false`
 * - `showLastSeen === false`     → `lastSeen: null`
 * - fehlende/`undefined` Settings → alles sichtbar (Default `true`)
 */
export function maskPresence<T extends MaskableUser>(user: T): Omit<T, 'settings'> {
  const { settings, ...rest } = user;
  const result = { ...rest } as Record<string, unknown>;

  if ('isOnline' in result && settings?.showOnlineStatus === false) {
    result.isOnline = false;
  }
  if ('lastSeen' in result && settings?.showLastSeen === false) {
    result.lastSeen = null;
  }

  return result as Omit<T, 'settings'>;
}
