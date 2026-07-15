import { describe, it, expect, vi, beforeEach, beforeAll, afterEach } from 'vitest';

/**
 * PURE UNIT TESTS für Konto-Löschung (Tombstone) + Melden.
 * specs/appstore-compliance.md §1 (DELETE /api/users/me) + §2 (POST /api/reports).
 *
 * Muster wie api-group-invites.test.ts: prismaMock (in-memory spies) +
 * interaktive $transaction-Passthrough + installIoSpy. Auth läuft ECHT über den
 * JWT-Verifier (authUserId → Bearer); comparePassword/hashPassword sind das echte
 * lib/auth-Modul (bcrypt).
 */

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findUnique: vi.fn(), update: vi.fn() },
    conversationParticipant: { findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    conversation: { delete: vi.fn() },
    refreshToken: { deleteMany: vi.fn() },
    preKeyBundle: { deleteMany: vi.fn() },
    oneTimePreKey: { deleteMany: vi.fn() },
    keyBackup: { deleteMany: vi.fn() },
    userSettings: { deleteMany: vi.fn() },
    contact: { deleteMany: vi.fn() },
    report: { findFirst: vi.fn(), create: vi.fn() },
  },
}));

// Interaktive Transaktion: Callback mit demselben Mock als `tx` ausführen.
(prismaMock as Record<string, unknown>).$transaction = vi.fn(
  async (fn: (tx: typeof prismaMock) => Promise<unknown>) => fn(prismaMock),
);

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }));

import { DELETE as deleteMe } from '@/app/api/users/me/route';
import { POST as reportPost } from '@/app/api/reports/route';
import { hashPassword } from '@/lib/auth';
import { makeRequest, authedRequest, installIoSpy, type IoSpy } from './helpers/request';

const ME = 'user-me';
const PASSWORD = 'Correct1Password';
let PW_HASH = '';

let io: IoSpy;

beforeAll(async () => {
  PW_HASH = await hashPassword(PASSWORD);
});

beforeEach(() => {
  for (const model of Object.values(prismaMock)) {
    if (typeof model === 'function') continue;
    for (const fn of Object.values(model)) (fn as ReturnType<typeof vi.fn>).mockReset();
  }
  // Purge-Defaults
  for (const m of ['refreshToken', 'preKeyBundle', 'oneTimePreKey', 'keyBackup', 'userSettings', 'contact'] as const) {
    (prismaMock as any)[m].deleteMany.mockResolvedValue({ count: 0 });
  }
  prismaMock.conversationParticipant.updateMany.mockResolvedValue({ count: 0 });
  prismaMock.user.update.mockResolvedValue({ id: ME });
  io = installIoSpy();
});

afterEach(() => io.restore());

// conversationParticipant.findMany bedient drei Aufrufer über die Args.
function participantFindMany(opts: {
  adminGroups?: { conversationId: string }[];
  active?: { conversationId: string }[];
  nextAdmin?: { id: string } | null;
}) {
  prismaMock.conversationParticipant.findMany.mockImplementation((args: any) => {
    if (args?.where?.role === 'ADMIN') return Promise.resolve(opts.adminGroups ?? []);
    if (args?.where?.userId?.not) return Promise.resolve(opts.nextAdmin ? [opts.nextAdmin] : []);
    return Promise.resolve(opts.active ?? []);
  });
}

describe('DELETE /api/users/me — Konto-Löschung (Tombstone)', () => {
  it('lehnt ohne Token ab (401)', async () => {
    const res = await deleteMe(makeRequest('/api/users/me', { method: 'DELETE', body: { password: PASSWORD } }));
    expect(res.status).toBe(401);
  });

  it('lehnt falsches Passwort ab (401)', async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: ME, password: PW_HASH, isDeleted: false });
    const res = await deleteMe(
      authedRequest('/api/users/me', ME, { method: 'DELETE', body: { password: 'Wrong1Password' } }),
    );
    const body = await res.json();
    expect(res.status).toBe(401);
    expect(body.code).toBe('ACCOUNT_CURRENT_PASSWORD_WRONG');
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it('lehnt bereits gelöschtes Konto ab (410)', async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: ME, password: PW_HASH, isDeleted: true });
    const res = await deleteMe(
      authedRequest('/api/users/me', ME, { method: 'DELETE', body: { password: PASSWORD } }),
    );
    expect(res.status).toBe(410);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it('anonymisiert + purged bei korrektem Passwort (200)', async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: ME, password: PW_HASH, isDeleted: false });
    participantFindMany({ adminGroups: [], active: [{ conversationId: 'c1' }] });

    const res = await deleteMe(
      authedRequest('/api/users/me', ME, { method: 'DELETE', body: { password: PASSWORD } }),
    );
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.success).toBe(true);

    // Tombstone-Felder
    const upd = prismaMock.user.update.mock.calls[0][0];
    expect(upd.where).toEqual({ id: ME });
    expect(upd.data.name).toBe('Gelöschter Nutzer');
    expect(upd.data.email).toBe(`deleted+${ME}@deleted.invalid`);
    expect(upd.data.avatarUrl).toBeNull();
    expect(upd.data.statusText).toBeNull();
    expect(upd.data.isDeleted).toBe(true);
    expect(upd.data.isActive).toBe(false);
    expect(upd.data.pushToken).toBeNull();
    expect(upd.data.deletedAt).toBeInstanceOf(Date);
    // Passwort wird auf einen unbrauchbaren bcrypt-Hash gesetzt (≠ altes PW)
    expect(typeof upd.data.password).toBe('string');
    expect(upd.data.password).not.toBe(PW_HASH);

    // Purge
    expect(prismaMock.refreshToken.deleteMany).toHaveBeenCalledWith({ where: { userId: ME } });
    expect(prismaMock.preKeyBundle.deleteMany).toHaveBeenCalledWith({ where: { userId: ME } });
    expect(prismaMock.oneTimePreKey.deleteMany).toHaveBeenCalledWith({ where: { userId: ME } });
    expect(prismaMock.keyBackup.deleteMany).toHaveBeenCalledWith({ where: { userId: ME } });
    expect(prismaMock.userSettings.deleteMany).toHaveBeenCalledWith({ where: { userId: ME } });
    expect(prismaMock.contact.deleteMany).toHaveBeenCalledWith({
      where: { OR: [{ userId: ME }, { contactId: ME }] },
    });
    expect(prismaMock.conversationParticipant.updateMany).toHaveBeenCalled();

    // Socket
    expect(io.emittedTo('conversation:c1')).toContainEqual(
      expect.objectContaining({ event: 'user:left', payload: { userId: ME } }),
    );
    expect(io.emittedTo(`user:${ME}`)).toContainEqual(
      expect.objectContaining({ event: 'user:deleted', payload: { userId: ME } }),
    );
  });

  it('übergibt Gruppen-Admin an ältestes Mitglied', async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: ME, password: PW_HASH, isDeleted: false });
    participantFindMany({
      adminGroups: [{ conversationId: 'g1' }],
      active: [{ conversationId: 'g1' }],
      nextAdmin: { id: 'part-u2' },
    });

    const res = await deleteMe(
      authedRequest('/api/users/me', ME, { method: 'DELETE', body: { password: PASSWORD } }),
    );
    expect(res.status).toBe(200);
    expect(prismaMock.conversationParticipant.update).toHaveBeenCalledWith({
      where: { id: 'part-u2' },
      data: { role: 'ADMIN' },
    });
    expect(prismaMock.conversation.delete).not.toHaveBeenCalled();
  });

  it('löscht die Gruppe, wenn der Admin letztes Mitglied ist', async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: ME, password: PW_HASH, isDeleted: false });
    participantFindMany({
      adminGroups: [{ conversationId: 'g1' }],
      active: [{ conversationId: 'g1' }],
      nextAdmin: null,
    });

    const res = await deleteMe(
      authedRequest('/api/users/me', ME, { method: 'DELETE', body: { password: PASSWORD } }),
    );
    expect(res.status).toBe(200);
    expect(prismaMock.conversation.delete).toHaveBeenCalledWith({ where: { id: 'g1' } });
    expect(prismaMock.conversationParticipant.update).not.toHaveBeenCalled();
  });
});

describe('POST /api/reports — Melden', () => {
  it('lehnt ohne Token ab (401)', async () => {
    const res = await reportPost(
      makeRequest('/api/reports', { method: 'POST', body: { reportedUserId: 'u2', reason: 'spam' } }),
    );
    expect(res.status).toBe(401);
  });

  it('lehnt fehlende reportedUserId ab (400)', async () => {
    const res = await reportPost(
      authedRequest('/api/reports', ME, { method: 'POST', body: { reason: 'spam' } }),
    );
    expect(res.status).toBe(400);
    expect(prismaMock.report.create).not.toHaveBeenCalled();
  });

  it('lehnt ungültigen Grund ab (400)', async () => {
    const res = await reportPost(
      authedRequest('/api/reports', ME, { method: 'POST', body: { reportedUserId: 'u2', reason: 'nonsense' } }),
    );
    expect(res.status).toBe(400);
    expect(prismaMock.report.create).not.toHaveBeenCalled();
  });

  it('lehnt Selbstmeldung ab (400)', async () => {
    const res = await reportPost(
      authedRequest('/api/reports', ME, { method: 'POST', body: { reportedUserId: ME, reason: 'spam' } }),
    );
    expect(res.status).toBe(400);
    expect(prismaMock.report.create).not.toHaveBeenCalled();
  });

  it('legt eine Meldung an (201)', async () => {
    prismaMock.report.findFirst.mockResolvedValue(null);
    prismaMock.report.create.mockResolvedValue({ id: 'r1' });
    const res = await reportPost(
      authedRequest('/api/reports', ME, {
        method: 'POST',
        body: { reportedUserId: 'u2', conversationId: 'c1', messageId: 'm1', reason: 'harassment', note: 'böse' },
      }),
    );
    const body = await res.json();
    expect(res.status).toBe(201);
    expect(body.data.success).toBe(true);
    const arg = prismaMock.report.create.mock.calls[0][0];
    expect(arg.data).toMatchObject({
      reportedUserId: 'u2',
      reportedByUserId: ME,
      conversationId: 'c1',
      messageId: 'm1',
      reason: 'harassment',
      note: 'böse',
    });
  });

  it('ist idempotent bei Doppel-Report < 24h (201, kein Duplikat)', async () => {
    prismaMock.report.findFirst.mockResolvedValue({ id: 'existing' });
    const res = await reportPost(
      authedRequest('/api/reports', ME, { method: 'POST', body: { reportedUserId: 'u2', reason: 'abuse' } }),
    );
    expect(res.status).toBe(201);
    expect(prismaMock.report.create).not.toHaveBeenCalled();
  });
});
