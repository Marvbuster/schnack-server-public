import type { PushTemplateKey } from '../codes';

// DE = Quellsprache/SSOT (specs/i18n.md G2). Die 4 vom Server gerenderten
// Push-Texte (specs/i18n.md G8). E2E: NIE Nachrichteninhalt — nur generische
// Templates + server-seitig im Klartext vorliegende Namen (Absender/Gruppe).
export const pushTemplates = {
  new_message: 'Neue Nachricht',
  announcement: 'Ankündigung',
  group_invite_title: 'Gruppen-Einladung',
  group_invite_body: "{inviterName} hat dich in ‚{groupName}' eingeladen",
} satisfies Record<PushTemplateKey, string>;
