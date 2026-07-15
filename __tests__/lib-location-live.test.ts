import { describe, it, expect, beforeEach } from 'vitest';
import {
  createLocationModule,
  isValidPayload,
  MAX_PAYLOAD_B64_CHARS,
  LIVE_RATE_LIMIT,
} from '../lib/location-live.js';

/**
 * Unit tests for the ephemeral live-location relay (specs/location-sharing.md
 * §3) — lib/location-live.js, consumed by server.js at runtime.
 *
 * Harness mirrors lib-calls.test.ts: no real socket.io stack. We drive the
 * attached handler with fake sockets (spies on emit/to) and a fake prisma
 * (conversation lookup honours the where clause). This pins: blind per-
 * recipient relay with SERVER-set fromUserId, spoof resistance, participant
 * authorization + recipient filtering, `stopped` passthrough, the 8 KiB
 * payload cap, the 30/60 s rate limit — and that payload is NEVER logged or
 * persisted (server stays E2E-blind, §3.3.2).
 */

// --- Fixtures ----------------------------------------------------------------

const SENDER = 'aaaa-sender';
const RECIP_1 = 'bbbb-recip1';
const RECIP_2 = 'cccc-recip2';
const STRANGER = 'dddd-stranger';
const LEFT_USER = 'eeee-left';
const CONVO = 'convo-group-1';
const MSG_ID = 'msg-live-start-1';
const PAYLOAD_1 = 'b64-tick-for-recip1==';
const PAYLOAD_2 = 'b64-tick-for-recip2==';

interface Emitted {
  room: string;
  event: string;
  payload: any;
}

function makeIo() {
  const emitted: Emitted[] = [];
  return {
    emitted,
    to(room: string) {
      return { emit: (event: string, payload: any) => emitted.push({ room, event, payload }) };
    },
    /** helper: which events went to a room */
    sent(room: string, event: string) {
      return emitted.filter((e) => e.room === room && e.event === event);
    },
  };
}

function makeSocket(userId: string, id = `sock-${userId}`) {
  const handlers = new Map<string, (data: any) => any>();
  const emitted: { event: string; payload: any }[] = [];
  return {
    id,
    data: { userId },
    emitted,
    on(event: string, fn: (data: any) => any) {
      handlers.set(event, fn);
    },
    emit(event: string, payload: any) {
      emitted.push({ event, payload });
    },
    async trigger(event: string, data: any) {
      await handlers.get(event)?.(data);
    },
  };
}

interface ConvoRow {
  id: string;
  participants: { userId: string; leftAt: Date | null }[];
}

/** Fake prisma: conversation.findUnique honours the where clause; EVERY model
 *  access is recorded so we can prove the module never writes anything. */
function makePrisma(convos?: ConvoRow[]) {
  const rows = convos ?? [
    {
      id: CONVO,
      participants: [
        { userId: SENDER, leftAt: null },
        { userId: RECIP_1, leftAt: null },
        { userId: RECIP_2, leftAt: null },
        { userId: LEFT_USER, leftAt: new Date(1_700_000_000_000) },
      ],
    },
  ];
  const modelAccess: string[] = [];
  const findUniqueCalls: any[] = [];
  const target: any = {
    conversation: {
      findUnique: async ({ where }: any) => {
        findUniqueCalls.push(where);
        const c = rows.find((x) => x.id === where.id);
        if (!c) return null;
        return { participants: c.participants };
      },
    },
  };
  const prisma = new Proxy(target, {
    get(t, prop) {
      if (typeof prop === 'string' && !['then'].includes(prop)) modelAccess.push(prop);
      return t[prop as string];
    },
  });
  return { prisma, modelAccess, findUniqueCalls };
}

function makeHarness(opts: { convos?: ConvoRow[]; now?: () => number } = {}) {
  const io = makeIo();
  const { prisma, modelAccess, findUniqueCalls } = makePrisma(opts.convos);
  const logs: string[] = [];
  const mod = createLocationModule({
    io,
    prisma,
    now: opts.now ?? Date.now,
    log: (tag, msg) => logs.push(`${tag}:${msg}`),
  });
  const socket = makeSocket(SENDER);
  mod.attach(socket);
  return { io, socket, logs, modelAccess, findUniqueCalls };
}

function tick(overrides: any = {}) {
  return {
    conversationId: CONVO,
    messageId: MSG_ID,
    recipients: [
      { userId: RECIP_1, payload: PAYLOAD_1 },
      { userId: RECIP_2, payload: PAYLOAD_2 },
    ],
    ...overrides,
  };
}

// --- Tests --------------------------------------------------------------------

describe('location:live — blind relay (authorized participant)', () => {
  it('relays each recipient exactly their own payload into user:<id>', async () => {
    const { io, socket } = makeHarness();
    await socket.trigger('location:live', tick());

    const r1 = io.sent(`user:${RECIP_1}`, 'location:live');
    const r2 = io.sent(`user:${RECIP_2}`, 'location:live');
    expect(r1).toHaveLength(1);
    expect(r2).toHaveLength(1);
    // Feld-Namen case-sensitive, exakt Spec §3.3
    expect(r1[0].payload).toEqual({
      conversationId: CONVO,
      messageId: MSG_ID,
      fromUserId: SENDER,
      payload: PAYLOAD_1,
      stopped: false,
    });
    expect(r2[0].payload.payload).toBe(PAYLOAD_2);
    expect(io.emitted).toHaveLength(2); // niemand sonst
  });

  it('sets fromUserId from the socket JWT — client-spoofed fromUserId is ignored', async () => {
    const { io, socket } = makeHarness();
    await socket.trigger('location:live', tick({ fromUserId: 'evil-spoofed-user' }));

    const r1 = io.sent(`user:${RECIP_1}`, 'location:live');
    expect(r1).toHaveLength(1);
    expect(r1[0].payload.fromUserId).toBe(SENDER);
    expect(JSON.stringify(io.emitted)).not.toContain('evil-spoofed-user');
  });

  it('passes stopped:true through to every recipient', async () => {
    const { io, socket } = makeHarness();
    await socket.trigger('location:live', tick({ stopped: true }));

    expect(io.sent(`user:${RECIP_1}`, 'location:live')[0].payload.stopped).toBe(true);
    expect(io.sent(`user:${RECIP_2}`, 'location:live')[0].payload.stopped).toBe(true);
  });

  it('defaults stopped to false when omitted', async () => {
    const { io, socket } = makeHarness();
    await socket.trigger('location:live', tick());
    expect(io.sent(`user:${RECIP_1}`, 'location:live')[0].payload.stopped).toBe(false);
  });
});

describe('location:live — authorization', () => {
  it('drops silently when sender is not a participant of the conversation', async () => {
    const { io, socket } = makeHarness({
      convos: [
        {
          id: CONVO,
          participants: [
            { userId: RECIP_1, leftAt: null },
            { userId: RECIP_2, leftAt: null },
          ],
        },
      ],
    });
    await socket.trigger('location:live', tick());
    expect(io.emitted).toHaveLength(0);
    expect(socket.emitted).toHaveLength(0); // kein Fehler-Echo (kein Oracle)
  });

  it('drops silently when sender has left the conversation (leftAt set)', async () => {
    const { io, socket } = makeHarness({
      convos: [
        {
          id: CONVO,
          participants: [
            { userId: SENDER, leftAt: new Date(1_700_000_000_000) },
            { userId: RECIP_1, leftAt: null },
          ],
        },
      ],
    });
    await socket.trigger('location:live', tick());
    expect(io.emitted).toHaveLength(0);
  });

  it('drops silently for an unknown/foreign conversationId', async () => {
    const { io, socket } = makeHarness();
    await socket.trigger('location:live', tick({ conversationId: 'convo-does-not-exist' }));
    expect(io.emitted).toHaveLength(0);
  });

  it('filters recipients who are not active participants, delivers the rest', async () => {
    const { io, socket } = makeHarness();
    await socket.trigger(
      'location:live',
      tick({
        recipients: [
          { userId: RECIP_1, payload: PAYLOAD_1 },
          { userId: STRANGER, payload: 'blob-for-stranger' }, // nie Teilnehmer
          { userId: LEFT_USER, payload: 'blob-for-left' }, // leftAt gesetzt
          { userId: SENDER, payload: 'blob-for-self' }, // Sender selbst
        ],
      }),
    );
    expect(io.sent(`user:${RECIP_1}`, 'location:live')).toHaveLength(1);
    expect(io.emitted).toHaveLength(1);
    expect(io.sent(`user:${STRANGER}`, 'location:live')).toHaveLength(0);
    expect(io.sent(`user:${LEFT_USER}`, 'location:live')).toHaveLength(0);
    expect(io.sent(`user:${SENDER}`, 'location:live')).toHaveLength(0);
  });
});

describe('location:live — shape validation & caps', () => {
  it.each([
    ['missing conversationId', tick({ conversationId: undefined })],
    ['non-string conversationId', tick({ conversationId: 42 })],
    ['missing messageId', tick({ messageId: '' })],
    ['recipients not an array', tick({ recipients: 'nope' })],
    ['empty recipients', tick({ recipients: [] })],
    ['recipient without userId', tick({ recipients: [{ payload: PAYLOAD_1 }] })],
    ['recipient with empty payload', tick({ recipients: [{ userId: RECIP_1, payload: '' }] })],
    ['non-bool stopped', tick({ stopped: 'yes' })],
    ['null event data', null],
  ])('drops garbage silently: %s', async (_name, data) => {
    const { io, socket, findUniqueCalls } = makeHarness();
    await socket.trigger('location:live', data);
    expect(io.emitted).toHaveLength(0);
    expect(findUniqueCalls).toHaveLength(0); // Shape-Check läuft VOR der DB
  });

  it('drops the whole tick when any payload exceeds 8 KiB Base64', async () => {
    const { io, socket } = makeHarness();
    const huge = 'x'.repeat(MAX_PAYLOAD_B64_CHARS + 1);
    await socket.trigger(
      'location:live',
      tick({ recipients: [{ userId: RECIP_1, payload: huge }] }),
    );
    expect(io.emitted).toHaveLength(0);
  });

  it('accepts a payload at exactly the 8 KiB cap', async () => {
    const { io, socket } = makeHarness();
    const max = 'x'.repeat(MAX_PAYLOAD_B64_CHARS);
    await socket.trigger(
      'location:live',
      tick({ recipients: [{ userId: RECIP_1, payload: max }] }),
    );
    expect(io.sent(`user:${RECIP_1}`, 'location:live')).toHaveLength(1);
  });

  it('isValidPayload enforces non-empty string within the cap', () => {
    expect(isValidPayload('abc')).toBe(true);
    expect(isValidPayload('')).toBe(false);
    expect(isValidPayload(123)).toBe(false);
    expect(isValidPayload('x'.repeat(MAX_PAYLOAD_B64_CHARS + 1))).toBe(false);
  });
});

describe('location:live — rate limit (30 / 60 s per user)', () => {
  it('drops ticks beyond the window budget, recovers after the window', async () => {
    let t = 1_000_000;
    const { io, socket } = makeHarness({ now: () => t });

    for (let i = 0; i < LIVE_RATE_LIMIT.max; i++) {
      await socket.trigger('location:live', tick());
    }
    expect(io.sent(`user:${RECIP_1}`, 'location:live')).toHaveLength(LIVE_RATE_LIMIT.max);

    await socket.trigger('location:live', tick()); // #31 → drop
    expect(io.sent(`user:${RECIP_1}`, 'location:live')).toHaveLength(LIVE_RATE_LIMIT.max);

    t += LIVE_RATE_LIMIT.windowMs + 1; // Fenster vorbei
    await socket.trigger('location:live', tick());
    expect(io.sent(`user:${RECIP_1}`, 'location:live')).toHaveLength(LIVE_RATE_LIMIT.max + 1);
  });
});

describe('location:live — server stays blind (no persistence, no payload logs)', () => {
  it('never logs payload content and never touches any prisma model besides conversation.findUnique', async () => {
    const { io, socket, logs, modelAccess } = makeHarness();
    await socket.trigger('location:live', tick());
    await socket.trigger('location:live', tick({ stopped: true }));

    // Relay fand statt …
    expect(io.sent(`user:${RECIP_1}`, 'location:live')).toHaveLength(2);

    // … aber KEIN Log enthält je einen Payload-Blob (§3.3.2)
    const allLogs = logs.join('\n');
    expect(allLogs).not.toContain(PAYLOAD_1);
    expect(allLogs).not.toContain(PAYLOAD_2);

    // … und es gab keinerlei Persistenz: einziges berührtes Prisma-Model ist
    // `conversation` (read-only findUnique für die Autorisierung).
    expect(new Set(modelAccess)).toEqual(new Set(['conversation']));
  });

  it('logs only a diagnostic (without payload) when the authz lookup throws', async () => {
    const io = makeIo();
    const logs: string[] = [];
    const prisma = {
      conversation: {
        findUnique: async () => {
          throw new Error('db down');
        },
      },
    };
    const mod = createLocationModule({ io, prisma, log: (tag, msg) => logs.push(`${tag}:${msg}`) });
    const socket = makeSocket(SENDER);
    mod.attach(socket);

    await socket.trigger('location:live', tick());
    expect(io.emitted).toHaveLength(0);
    expect(logs.join('\n')).toContain('db down');
    expect(logs.join('\n')).not.toContain(PAYLOAD_1);
  });
});
