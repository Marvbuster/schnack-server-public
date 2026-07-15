import type { ReportErrorCode } from '../codes';

// EN abgeleitet aus DE (specs/i18n-glossary.md §1 „you", §3 Report).
// Feldname (reportedUserId) bleibt unübersetzt (§2).
export const reports = {
  REPORT_TARGET_REQUIRED: 'reportedUserId required',
  REPORT_INVALID_REASON: 'Invalid reason',
  REPORT_SELF: "You can't report yourself",
} satisfies Record<ReportErrorCode, string>;
