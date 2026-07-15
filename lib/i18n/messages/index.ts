// Statisches Message-Barrel (specs/i18n.md §4.1) — wird NUR im Setup (Stage 1)
// bzw. beim Anlegen NEUER Domänen (Stage 2) angefasst, nie durch Fan-out an
// bestehenden Domänen.
//
// Jede Domäne liefert `Record<<Domain>ErrorCode, string>`; das Spread mergt sie
// pro Locale. Der abschließende `satisfies Record<Locale, Record<ErrorCode, string>>`
// erzwingt Key-Parität über alle drei Sprachen COMPILE-TIME: fehlt ein Code in
// einem Locale-Modul, schlägt bereits `next build`/`tsc` fehl.

import type { Locale } from '../locale';
import type { ErrorCode } from './codes';

import { auth as authDe } from './de/auth';
import { conversations as conversationsDe } from './de/conversations';
import { push as pushDe } from './de/push';
import { games as gamesDe } from './de/games';
import { contacts as contactsDe } from './de/contacts';
import { reports as reportsDe } from './de/reports';
import { invites as invitesDe } from './de/invites';
import { account as accountDe } from './de/account';
import { webLogin as webLoginDe } from './de/web-login';
import { keys as keysDe } from './de/keys';
import { media as mediaDe } from './de/media';
import { admin as adminDe } from './de/admin';
import { system as systemDe } from './de/system';
import { auth as authEn } from './en/auth';
import { conversations as conversationsEn } from './en/conversations';
import { push as pushEn } from './en/push';
import { games as gamesEn } from './en/games';
import { contacts as contactsEn } from './en/contacts';
import { reports as reportsEn } from './en/reports';
import { invites as invitesEn } from './en/invites';
import { account as accountEn } from './en/account';
import { webLogin as webLoginEn } from './en/web-login';
import { keys as keysEn } from './en/keys';
import { media as mediaEn } from './en/media';
import { admin as adminEn } from './en/admin';
import { system as systemEn } from './en/system';
import { auth as authFr } from './fr/auth';
import { conversations as conversationsFr } from './fr/conversations';
import { push as pushFr } from './fr/push';
import { games as gamesFr } from './fr/games';
import { contacts as contactsFr } from './fr/contacts';
import { reports as reportsFr } from './fr/reports';
import { invites as invitesFr } from './fr/invites';
import { account as accountFr } from './fr/account';
import { webLogin as webLoginFr } from './fr/web-login';
import { keys as keysFr } from './fr/keys';
import { media as mediaFr } from './fr/media';
import { admin as adminFr } from './fr/admin';
import { system as systemFr } from './fr/system';

export const messages = {
  de: { ...authDe, ...conversationsDe, ...pushDe, ...gamesDe, ...contactsDe, ...reportsDe, ...invitesDe, ...accountDe, ...webLoginDe, ...keysDe, ...mediaDe, ...adminDe, ...systemDe },
  en: { ...authEn, ...conversationsEn, ...pushEn, ...gamesEn, ...contactsEn, ...reportsEn, ...invitesEn, ...accountEn, ...webLoginEn, ...keysEn, ...mediaEn, ...adminEn, ...systemEn },
  fr: { ...authFr, ...conversationsFr, ...pushFr, ...gamesFr, ...contactsFr, ...reportsFr, ...invitesFr, ...accountFr, ...webLoginFr, ...keysFr, ...mediaFr, ...adminFr, ...systemFr },
} satisfies Record<Locale, Record<ErrorCode, string>>;
