/**
 * Shared shapes + mappers for the contacts / friend-request API.
 *
 * Field names here are part of the cross-platform contract (iOS + Android DTOs
 * must match byte-for-byte, case-sensitive). See specs/contacts-friend-requests.md.
 */

import { maskPresence } from '@/lib/privacy';

/**
 * Public user projection embedded in contact / request DTOs (`user`).
 *
 * `settings` (showOnlineStatus/showLastSeen) is selected ONLY so the mappers can
 * apply `maskPresence` (Spec §B2). It is stripped before serialization and never
 * reaches the wire — see `mapContactEntry` / `mapRequestEntry`.
 */
export const USER_MINI_SELECT = {
  id: true,
  name: true,
  email: true,
  avatarUrl: true,
  statusText: true,
  isOnline: true,
  lastSeen: true,
  settings: { select: { showOnlineStatus: true, showLastSeen: true } },
} as const;

export type UserMini = {
  id: string;
  name: string;
  email: string;
  avatarUrl: string | null;
  statusText: string | null;
  isOnline: boolean;
  lastSeen: Date | null;
  settings?: { showOnlineStatus?: boolean; showLastSeen?: boolean } | null;
};

/** A Contact row as far as the mappers care about it. */
export interface ContactRow {
  id: string;
  contactId: string;
  status: string;
  nickname: string | null;
  isBlocked: boolean;
  isFavorite: boolean;
  createdAt?: Date;
}

/** `ContactEntry` — the shape returned by GET /api/contacts and accept/add. */
export function mapContactEntry(row: ContactRow, user: UserMini) {
  return {
    id: row.id,
    contactId: row.contactId,
    status: row.status,
    nickname: row.nickname ?? null,
    isBlocked: row.isBlocked,
    isFavorite: row.isFavorite,
    // Presence-Maskierung (Spec §B2) + strippt die settings-Relation.
    user: maskPresence(user),
  };
}

/** `ContactRequestEntry` — one pending friend request (incoming or outgoing). */
export function mapRequestEntry(
  row: { id: string; userId: string; contactId: string; status: string; createdAt: Date },
  direction: 'incoming' | 'outgoing',
  user: UserMini,
) {
  return {
    id: row.id,
    fromUserId: row.userId,
    toUserId: row.contactId,
    status: row.status,
    direction,
    createdAt: row.createdAt,
    // Presence-Maskierung (Spec §B2) + strippt die settings-Relation.
    user: maskPresence(user),
  };
}
