import type { ReportErrorCode } from '../codes';

// FR abgeleitet aus DE, Register „tu" (specs/i18n-glossary.md §1/E7, §3 Signaler).
// Feldname (reportedUserId) bleibt unübersetzt (§2).
export const reports = {
  REPORT_TARGET_REQUIRED: 'reportedUserId requis',
  REPORT_INVALID_REASON: 'Motif invalide',
  REPORT_SELF: 'Tu ne peux pas te signaler toi-même',
} satisfies Record<ReportErrorCode, string>;
