/**
 * Socket auto-join on connect — server-authoritative room membership.
 *
 * Mirrors the io-spy style used elsewhere in __tests__: instead of booting the
 * full socket.io stack we drive the extracted handler logic
 * (`joinActiveConversationRooms`) with a fake socket (spies on `join`) and a
 * fake prisma whose `conversationParticipant.findMany` honours the `where`
 * clause — so we assert both the query shape AND which rooms get joined.
 *
 * Covered by Dockerfile prod stage: `lib/` is COPYed wholesale, and the helper
 * receives prisma from server.js (no own client) — no new runtime dep.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { joinActiveConversationRooms } from '../lib/socket-rooms.js';

const USER = 'user-1';

interface ParticipantRow {
  userId: string;
  conversationId: string;
  leftAt: Date | null;
}

/** Fake socket recording every room it was asked to join. */
function makeSocketSpy() {
  const joined: string[] = [];
  return {
    join: (room: string) => { joined.push(room); },
    joined,
  };
}

/**
 * Fake prisma. `findMany` filters the seeded rows by the supplied `where`
 * (userId + leftAt: null) exactly like the real client would, and records the
 * args so we can assert the query shape.
 */
function makePrisma(rows: ParticipantRow[]) {
  const calls: any[] = [];
  return {
    calls,
    conversationParticipant: {
      findMany: async (args: any) => {
        calls.push(args);
        const { userId, leftAt } = args.where;
        return rows
          .filter((r) => r.userId === userId && r.leftAt === leftAt)
          .map((r) => ({ conversationId: r.conversationId }));
      },
    },
  };
}

describe('joinActiveConversationRooms', () => {
  let socket: ReturnType<typeof makeSocketSpy>;

  beforeEach(() => {
    socket = makeSocketSpy();
  });

  it('joins every active conversation room (leftAt = null)', async () => {
    const prisma = makePrisma([
      { userId: USER, conversationId: 'c1', leftAt: null },
      { userId: USER, conversationId: 'c2', leftAt: null },
      { userId: USER, conversationId: 'c3', leftAt: null },
    ]);

    const count = await joinActiveConversationRooms(socket, prisma as any, USER);

    expect(count).toBe(3);
    expect(socket.joined).toEqual([
      'conversation:c1',
      'conversation:c2',
      'conversation:c3',
    ]);
  });

  it('queries with the userId + leftAt:null filter and selects conversationId', async () => {
    const prisma = makePrisma([{ userId: USER, conversationId: 'c1', leftAt: null }]);

    await joinActiveConversationRooms(socket, prisma as any, USER);

    expect(prisma.calls).toHaveLength(1);
    expect(prisma.calls[0]).toEqual({
      where: { userId: USER, leftAt: null },
      select: { conversationId: true },
    });
  });

  it('does NOT join rooms the user has left (leftAt set)', async () => {
    const prisma = makePrisma([
      { userId: USER, conversationId: 'c1', leftAt: null },
      { userId: USER, conversationId: 'left-1', leftAt: new Date() },
      { userId: USER, conversationId: 'c2', leftAt: null },
    ]);

    const count = await joinActiveConversationRooms(socket, prisma as any, USER);

    expect(count).toBe(2);
    expect(socket.joined).toEqual(['conversation:c1', 'conversation:c2']);
    expect(socket.joined).not.toContain('conversation:left-1');
  });

  it('does NOT join conversations belonging to other users', async () => {
    const prisma = makePrisma([
      { userId: USER, conversationId: 'c1', leftAt: null },
      { userId: 'other-user', conversationId: 'foreign-1', leftAt: null },
    ]);

    await joinActiveConversationRooms(socket, prisma as any, USER);

    expect(socket.joined).toEqual(['conversation:c1']);
  });

  it('joins nothing when the user has no active conversations', async () => {
    const prisma = makePrisma([]);

    const count = await joinActiveConversationRooms(socket, prisma as any, USER);

    expect(count).toBe(0);
    expect(socket.joined).toEqual([]);
  });

  it('is resilient: a DB error never throws and joins nothing (fallback stays on client)', async () => {
    const prisma = {
      conversationParticipant: {
        findMany: async () => { throw new Error('DB hiccup'); },
      },
    };

    const count = await joinActiveConversationRooms(socket, prisma as any, USER);

    expect(count).toBe(0);
    expect(socket.joined).toEqual([]);
  });
});
