import type { ReportErrorCode } from '../codes';

// DE = Quellsprache/SSOT (specs/i18n.md G2). Glossar-konform
// (specs/i18n-glossary.md §3 Melden, §6 Server-Fehlerton).
// Feldname (reportedUserId) bleibt unübersetzt (§2).
export const reports = {
  REPORT_TARGET_REQUIRED: 'reportedUserId erforderlich',
  REPORT_INVALID_REASON: 'Ungültiger Grund',
  REPORT_SELF: 'Selbstmeldung nicht möglich',
} satisfies Record<ReportErrorCode, string>;
