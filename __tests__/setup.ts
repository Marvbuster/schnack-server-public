import { vi } from 'vitest';

// Token-Widerruf-Seam (Audit #14/#16) für die gesamte Suite zentral auf "gültig" stubben.
// Ohne das liefe der neue Per-Request-DB-Check (assertSessionValid → prisma.user.findUnique)
// in jeden der ~30 lokalen prisma-Mocks (→ 401) und würde Call-Counts verschieben.
// Die ECHTE Logik von assertSessionValid wird in __tests__/session-revocation.test.ts gegen
// einen eigenen Mock getestet (dort per vi.unmock reaktiviert); die Bump/Revoke-Pfade der
// Routen (Passwort/E-Mail/Admin) prüfen ihre Tests weiterhin selbst.
vi.mock('@/lib/session-guard', () => ({
  assertSessionValid: vi.fn().mockResolvedValue(true),
  // Force-Disconnect der Live-Sockets bei Token-Widerruf — in Unit-Tests No-op.
  disconnectUserSockets: vi.fn(),
}));
