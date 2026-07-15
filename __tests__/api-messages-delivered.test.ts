import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Pure UNIT tests for POST /api/messages/delivered (Spec §A1).
 *
 * Imports the route handler directly and drives it with a hand-built
 * NextRequest (shared helpers). Every IO boundary is mocked:
 *   - `@/lib/prisma` → in-memory vi.fn() spies
 *   - `globalThis.io` → installIoSpy() (captures delivered-ack emits)
 * Auth runs FOR REAL (a valid Bearer JWT via authUserId). No server, no DB.
 */

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    message: { findMany: vi.fn() },
    messageReceipt: { findMany: vi.fn(), updateMany: vi.fn() },
  },
}));

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }));

import { POST } from '@/app/api/messages/delivered/route';
import { makeRequest, installIoSpy, type IoSpy } from './helpers/request';

const CALLER = 'user-caller';
const SENDER = 'user-sender';

let io: IoSpy;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-07-03T10:00:00.000Z'));
  prismaMock.message.findMany.mockReset();
  prismaMock.messageReceipt.findMany.mockReset();
  prismaMock.messageReceipt.updateMany.mockReset();
  prismaMock.messageReceipt.updateMany.mockResolvedValue({ count: 0 });
  io = installIoSpy();
});

afterEach(() => {
  io.restore();
  vi.useRealTimers();
});

function req(body: unknown, authed = true) {
  return makeRequest('/api/messages/delivered', {
    method: 'POST',
    body,
    ...(authed ? { authUserId: CALLER } : {}),
  });
}

describe('POST /api/messages/delivered — auth + validation', () => {
  it('401 without a Bearer token', async () => {
    const res = await POST(req({ messageIds: ['m1'] }, false));
    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe('AUTH_UNAUTHORIZED');
    expect(prismaMock.message.findMany).not.toHaveBeenCalled();
  });

  it('400 when messageIds is missing', async () => {
    const res = await POST(req({}));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('MSG_INVALID_REQUEST');
    expect(prismaMock.message.findMany).not.toHaveBeenCalled();
  });

  it('400 when messageIds is an empty array', async () => {
    const res = await POST(req({ messageIds: [] }));
    expect(res.status).toBe(400);
    expect(prismaMock.message.findMany).not.toHaveBeenCalled();
  });

  it('400 when messageIds exceeds 200 entries', async () => {
    const ids = Array.from({ length: 201 }, (_, i) => `m${i}`);
    const res = await POST(req({ messageIds: ids }));
    expect(res.status).toBe(400);
    expect(prismaMock.message.findMany).not.toHaveBeenCalled();
  });

  it('400 when an element is not a string', async () => {
    const res = await POST(req({ messageIds: ['m1', 42] }));
    expect(res.status).toBe(400);
    expect(prismaMock.message.findMany).not.toHaveBeenCalled();
  });

  it('accepts exactly 200 ids (boundary)', async () => {
    const ids = Array.from({ length: 200 }, (_, i) => `m${i}`);
    prismaMock.message.findMany.mockResolvedValue([]); // all filtered → updated 0
    const res = await POST(req({ messageIds: ids }));
    expect(res.status).toBe(200);
    expect(prismaMock.message.findMany).toHaveBeenCalled();
  });
});

describe('POST /api/messages/delivered — behaviour', () => {
  it("ignores the caller's OWN messages (updated 0, no update, no acks)", async () => {
    prismaMock.message.findMany.mockResolvedValue([
      { id: 'm1', senderId: CALLER, conversationId: 'c1' },
    ]);
    const res = await POST(req({ messageIds: ['m1'] }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { updated: 0 } });
    expect(prismaMock.messageReceipt.findMany).not.toHaveBeenCalled();
    expect(prismaMock.messageReceipt.updateMany).not.toHaveBeenCalled();
    expect(io.emitted).toHaveLength(0);
  });

  it('sets deliveredAt on pending receipts and acks each sender byte-identically', async () => {
    prismaMock.message.findMany.mockResolvedValue([
      { id: 'm1', senderId: SENDER, conversationId: 'c1' },
      { id: 'm2', senderId: SENDER, conversationId: 'c2' },
    ]);
    prismaMock.messageReceipt.findMany.mockResolvedValue([
      { messageId: 'm1' },
      { messageId: 'm2' },
    ]);

    const res = await POST(req({ messageIds: ['m1', 'm2'] }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { updated: 2 } });

    // Only the caller's own, still-undelivered receipts are touched.
    expect(prismaMock.messageReceipt.updateMany).toHaveBeenCalledWith({
      where: { messageId: { in: ['m1', 'm2'] }, userId: CALLER, deliveredAt: null },
      data: { deliveredAt: new Date('2026-07-03T10:00:00.000Z') },
    });

    // Ack payload byte-identical to the socket path (server.js:234-239).
    const acks = io.emittedTo(`user:${SENDER}`);
    expect(acks).toHaveLength(2);
    expect(acks[0]).toEqual({
      room: `user:${SENDER}`,
      event: 'message:delivered-ack',
      payload: {
        messageId: 'm1',
        conversationId: 'c1',
        userId: CALLER,
        deliveredAt: '2026-07-03T10:00:00.000Z',
      },
    });
    expect(acks[1].payload).toEqual({
      messageId: 'm2',
      conversationId: 'c2',
      userId: CALLER,
      deliveredAt: '2026-07-03T10:00:00.000Z',
    });
  });

  it('is idempotent: a 2nd call with all-delivered receipts returns updated 0 and emits nothing', async () => {
    prismaMock.message.findMany.mockResolvedValue([
      { id: 'm1', senderId: SENDER, conversationId: 'c1' },
    ]);
    // No pending receipts (already delivered) → nothing to update, no double-ack.
    prismaMock.messageReceipt.findMany.mockResolvedValue([]);

    const res = await POST(req({ messageIds: ['m1'] }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { updated: 0 } });
    expect(prismaMock.messageReceipt.updateMany).not.toHaveBeenCalled();
    expect(io.emitted).toHaveLength(0);
  });

  it('only acks messages whose receipt was actually pending (partial pending set)', async () => {
    prismaMock.message.findMany.mockResolvedValue([
      { id: 'm1', senderId: SENDER, conversationId: 'c1' },
      { id: 'm2', senderId: SENDER, conversationId: 'c2' },
    ]);
    // m1 already delivered → only m2 is pending.
    prismaMock.messageReceipt.findMany.mockResolvedValue([{ messageId: 'm2' }]);

    const res = await POST(req({ messageIds: ['m1', 'm2'] }));
    expect(await res.json()).toEqual({ data: { updated: 1 } });

    const acks = io.emittedTo(`user:${SENDER}`);
    expect(acks).toHaveLength(1);
    expect(acks[0].payload).toMatchObject({ messageId: 'm2', conversationId: 'c2' });
  });

  it('null-guards global.io (no throw when io is absent)', async () => {
    io.restore();
    (globalThis as any).io = undefined;
    prismaMock.message.findMany.mockResolvedValue([
      { id: 'm1', senderId: SENDER, conversationId: 'c1' },
    ]);
    prismaMock.messageReceipt.findMany.mockResolvedValue([{ messageId: 'm1' }]);
    const res = await POST(req({ messageIds: ['m1'] }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { updated: 1 } });
  });
});
