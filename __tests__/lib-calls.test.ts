import { describe, it, expect, beforeEach } from 'vitest';
import {
  createCallModule,
  createCallRegistry,
  authorizeCallOffer,
  isValidCallId,
  isValidPayload,
  isValidIdentityKey,
  MAX_PAYLOAD_B64_CHARS,
  MAX_IDENTITY_KEY_B64_CHARS,
} from '../lib/calls.js';

/**
 * Unit tests for the 1:1 WebRTC call-signaling module (specs/video-calls.md
 * §3, §7) — lib/calls.js, consumed by server.js at runtime.
 *
 * Style mirrors socket-rooms.test.ts: no real socket.io stack. We drive the
 * attached handlers with fake sockets (spies on emit/to) and a fake prisma
 * (conversation/contact lookups honour the where clause; call.create/update
 * record their args). This pins: authorization order + unauthorized reject,
 * relay payload shapes (field names case-sensitive!), first-to-answer,
 * busy/reject, cancel/hangup status transitions, rate limit, payload cap,
 * offline VoIP-push trigger and the 60 s missed-sweep.
 */

// --- Fixtures ----------------------------------------------------------------

const CALLER = 'aaaa-caller';
const CALLEE = 'bbbb-callee';
const OTHER = 'cccc-other';
const CONVO = 'convo-direct-1';
const CALL_ID = '11111111-1111-4111-8111-111111111111';
const CALL_ID_2 = '22222222-2222-4222-9222-222222222222';

function uuidN(n: number): string {
  const h = n.toString(16).padStart(8, '0');
  return `${h}-0000-4000-8000-000000000000`;
}

interface Emitted {
  room: string;
  event: string;
  payload: any;
}

function makeIo() {
  const emitted: Emitted[] = [];
  const rooms = new Map<string, Set<string>>();
  return {
    emitted,
    rooms,
    to(room: string) {
      return { emit: (event: string, payload: any) => emitted.push({ room, event, payload }) };
    },
    sockets: { adapter: { rooms } },
    /** helper: which events went to a room */
    sent(room: string, event: string) {
      return emitted.filter((e) => e.room === room && e.event === event);
    },
  };
}

function makeSocket(userId: string, id = `sock-${userId}`) {
  const handlers = new Map<string, (data: any) => any>();
  const emitted: { event: string; payload: any }[] = [];
  const toEmitted: Emitted[] = [];
  return {
    id,
    data: { userId },
    emitted,
    toEmitted,
    on(event: string, fn: (data: any) => any) {
      handlers.set(event, fn);
    },
    emit(event: string, payload: any) {
      emitted.push({ event, payload });
    },
    to(room: string) {
      return { emit: (event: string, payload: any) => toEmitted.push({ room, event, payload }) };
    },
    async trigger(event: string, data: any) {
      await handlers.get(event)?.(data);
    },
  };
}

interface ConvoRow {
  id: string;
  type: string;
  participants: { userId: string; leftAt: Date | null }[];
}

function makePrisma(opts: { convos?: ConvoRow[]; blocked?: [string, string][] } = {}) {
  const convos = opts.convos ?? [
    {
      id: CONVO,
      type: 'DIRECT',
      participants: [
        { userId: CALLER, leftAt: null },
        { userId: CALLEE, leftAt: null },
      ],
    },
  ];
  const blocked = new Set((opts.blocked ?? []).map(([u, c]) => `${u}|${c}`));
  const creates: any[] = [];
  const updates: any[] = [];
  // Call-Log-Pipeline (§15): message.create + Conversation-Seiteneffekte
  const messages: any[] = [];
  const convoUpdates: any[] = [];
  const participantUpdates: any[] = [];
  return {
    creates,
    updates,
    messages,
    convoUpdates,
    participantUpdates,
    conversation: {
      findUnique: async ({ where }: any) => {
        const c = convos.find((x) => x.id === where.id);
        if (!c) return null;
        return { type: c.type, participants: c.participants };
      },
      update: async (args: any) => {
        convoUpdates.push(args);
        return args;
      },
    },
    conversationParticipant: {
      updateMany: async (args: any) => {
        participantUpdates.push(args);
        return { count: 0 };
      },
    },
    message: {
      create: async (args: any) => {
        const row = {
          id: `msg-${messages.length + 1}`,
          createdAt: new Date(1_700_000_000_000 + messages.length),
          ...args.data,
        };
        messages.push(args);
        return row;
      },
    },
    contact: {
      findUnique: async ({ where }: any) => {
        const { userId, contactId } = where.userId_contactId;
        return blocked.has(`${userId}|${contactId}`) ? { isBlocked: true } : null;
      },
    },
    call: {
      create: async (args: any) => {
        creates.push(args);
        return args.data;
      },
      update: async (args: any) => {
        updates.push(args);
        return args;
      },
    },
  };
}

// flush the fire-and-forget persist() microtask chain
const flush = () => new Promise((r) => setImmediate(r));

function offerPayload(overrides: Record<string, any> = {}) {
  return {
    callId: CALL_ID,
    conversationId: CONVO,
    toUserId: CALLEE,
    media: 'audio',
    payload: 'b64-encrypted-sdp-offer',
    senderIdentityKey: 'b64-identity-key',
    ...overrides,
  };
}

/** Wires a full module with one caller socket attached. */
function setup(opts: {
  prisma?: ReturnType<typeof makePrisma>;
  now?: () => number;
  sendCallPush?: (calleeId: string, info: any) => any;
} = {}) {
  const io = makeIo();
  const prisma = opts.prisma ?? makePrisma();
  const pushes: { calleeId: string; info: any }[] = [];
  const mod = createCallModule({
    io: io as any,
    prisma,
    now: opts.now,
    sendCallPush:
      opts.sendCallPush ?? ((calleeId: string, info: any) => void pushes.push({ calleeId, info })),
  });
  const caller = makeSocket(CALLER);
  mod.attach(caller as any);
  const callee = makeSocket(CALLEE, 'sock-callee-1');
  mod.attach(callee as any);
  // callee online by default (room non-empty → no VoIP push)
  io.rooms.set(`user:${CALLEE}`, new Set(['sock-callee-1']));
  return { io, prisma, mod, caller, callee, pushes };
}

// --- Validators ----------------------------------------------------------------

describe('isValidCallId (UUID v4, lowercase — §3.1)', () => {
  it('accepts a lowercase UUID v4', () => {
    expect(isValidCallId(CALL_ID)).toBe(true);
    expect(isValidCallId('9f1c2d3e-4a5b-4c6d-9e7f-0123456789ab')).toBe(true);
  });
  it('rejects uppercase, wrong version, wrong variant, garbage', () => {
    expect(isValidCallId('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee')).toBe(true);
    expect(isValidCallId('AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE')).toBe(false); // lowercase normativ
    expect(isValidCallId('11111111-1111-1111-8111-111111111111')).toBe(false); // v1
    expect(isValidCallId('11111111-1111-4111-0111-111111111111')).toBe(false); // variant
    expect(isValidCallId('not-a-uuid')).toBe(false);
    expect(isValidCallId(42)).toBe(false);
    expect(isValidCallId(undefined)).toBe(false);
  });
});

describe('isValidPayload (64 KiB Base64 cap — §3.5.5)', () => {
  it('accepts a payload at exactly the cap and rejects one char over', () => {
    expect(isValidPayload('a'.repeat(MAX_PAYLOAD_B64_CHARS))).toBe(true);
    expect(isValidPayload('a'.repeat(MAX_PAYLOAD_B64_CHARS + 1))).toBe(false);
  });
  it('rejects empty / non-string', () => {
    expect(isValidPayload('')).toBe(false);
    expect(isValidPayload(null)).toBe(false);
    expect(isValidPayload(123)).toBe(false);
  });
  it('cap is 65536 chars (64 KiB of ASCII base64)', () => {
    expect(MAX_PAYLOAD_B64_CHARS).toBe(65536);
  });
});

// --- authorizeCallOffer ---------------------------------------------------------

describe('authorizeCallOffer (§3.5.2–3)', () => {
  it('allows caller+callee of an active DIRECT conversation', async () => {
    const prisma = makePrisma();
    await expect(
      authorizeCallOffer(prisma, { callerId: CALLER, conversationId: CONVO, toUserId: CALLEE }),
    ).resolves.toBe(true);
  });

  it('denies unknown conversation', async () => {
    const prisma = makePrisma();
    await expect(
      authorizeCallOffer(prisma, { callerId: CALLER, conversationId: 'nope', toUserId: CALLEE }),
    ).resolves.toBe(false);
  });

  it('denies GROUP conversations', async () => {
    const prisma = makePrisma({
      convos: [
        {
          id: CONVO,
          type: 'GROUP',
          participants: [
            { userId: CALLER, leftAt: null },
            { userId: CALLEE, leftAt: null },
          ],
        },
      ],
    });
    await expect(
      authorizeCallOffer(prisma, { callerId: CALLER, conversationId: CONVO, toUserId: CALLEE }),
    ).resolves.toBe(false);
  });

  it('denies when caller is not a participant', async () => {
    const prisma = makePrisma();
    await expect(
      authorizeCallOffer(prisma, { callerId: OTHER, conversationId: CONVO, toUserId: CALLEE }),
    ).resolves.toBe(false);
  });

  it('denies when caller has left (leftAt set)', async () => {
    const prisma = makePrisma({
      convos: [
        {
          id: CONVO,
          type: 'DIRECT',
          participants: [
            { userId: CALLER, leftAt: new Date() },
            { userId: CALLEE, leftAt: null },
          ],
        },
      ],
    });
    await expect(
      authorizeCallOffer(prisma, { callerId: CALLER, conversationId: CONVO, toUserId: CALLEE }),
    ).resolves.toBe(false);
  });

  it('denies when toUserId is not the other participant', async () => {
    const prisma = makePrisma();
    await expect(
      authorizeCallOffer(prisma, { callerId: CALLER, conversationId: CONVO, toUserId: OTHER }),
    ).resolves.toBe(false);
  });

  it('denies self-call (toUserId === callerId)', async () => {
    const prisma = makePrisma();
    await expect(
      authorizeCallOffer(prisma, { callerId: CALLER, conversationId: CONVO, toUserId: CALLER }),
    ).resolves.toBe(false);
  });

  it('denies when the CALLEE has blocked the CALLER (no block oracle)', async () => {
    const prisma = makePrisma({ blocked: [[CALLEE, CALLER]] });
    await expect(
      authorizeCallOffer(prisma, { callerId: CALLER, conversationId: CONVO, toUserId: CALLEE }),
    ).resolves.toBe(false);
  });

  it('does NOT deny for the reverse block direction (caller blocked callee)', async () => {
    const prisma = makePrisma({ blocked: [[CALLER, CALLEE]] });
    await expect(
      authorizeCallOffer(prisma, { callerId: CALLER, conversationId: CONVO, toUserId: CALLEE }),
    ).resolves.toBe(true);
  });
});

// --- call:offer flow ------------------------------------------------------------

describe('call:offer', () => {
  it('relays to room user:<toUserId> with server-set fromUserId and exact field names', async () => {
    const { io, caller } = setup();
    await caller.trigger('call:offer', offerPayload());
    const relayed = io.sent(`user:${CALLEE}`, 'call:offer');
    expect(relayed).toHaveLength(1);
    expect(relayed[0].payload).toEqual({
      callId: CALL_ID,
      conversationId: CONVO,
      fromUserId: CALLER,
      media: 'audio',
      payload: 'b64-encrypted-sdp-offer',
      senderIdentityKey: 'b64-identity-key',
    });
  });

  it('overrides a client-spoofed fromUserId with the socket identity', async () => {
    const { io, caller } = setup();
    await caller.trigger('call:offer', offerPayload({ fromUserId: 'evil-spoof' }));
    expect(io.sent(`user:${CALLEE}`, 'call:offer')[0].payload.fromUserId).toBe(CALLER);
  });

  it('persists a Call row with status "ringing" (metadata only, no payload field)', async () => {
    const { prisma, caller } = setup();
    await caller.trigger('call:offer', offerPayload());
    await flush();
    expect(prisma.creates).toHaveLength(1);
    const data = prisma.creates[0].data;
    expect(data).toMatchObject({
      id: CALL_ID,
      conversationId: CONVO,
      callerId: CALLER,
      calleeId: CALLEE,
      media: 'audio',
      status: 'ringing',
    });
    expect(data.startedAt).toBeInstanceOf(Date);
    expect(JSON.stringify(data)).not.toContain('b64-encrypted-sdp-offer');
  });

  it('re-delivers a buffered offer to a freshly-connected (VoIP-woken) callee socket (§8)', async () => {
    const { io, caller, mod } = setup();
    io.rooms.delete(`user:${CALLEE}`); // Callee offline → Room-Relay ins Leere, Offer nur gepuffert
    await caller.trigger('call:offer', offerPayload());
    // Frisch per VoIP-Push geweckter Callee-Socket verbindet sich:
    const woken = makeSocket(CALLEE, 'sock-callee-woken');
    mod.attach(woken as any);
    const re = woken.emitted.filter((e) => e.event === 'call:offer');
    expect(re).toHaveLength(1);
    expect(re[0].payload).toEqual({
      callId: CALL_ID,
      conversationId: CONVO,
      fromUserId: CALLER,
      media: 'audio',
      payload: 'b64-encrypted-sdp-offer',
      senderIdentityKey: 'b64-identity-key',
    });
  });

  it('unauthorized (wrong convo) → call:reject ONLY to the caller socket, no relay, no DB row', async () => {
    const { io, prisma, caller } = setup();
    await caller.trigger('call:offer', offerPayload({ conversationId: 'foreign' }));
    await flush();
    expect(caller.emitted).toEqual([
      {
        event: 'call:reject',
        payload: { callId: CALL_ID, fromUserId: CALLEE, reason: 'unauthorized' },
      },
    ]);
    expect(io.emitted).toHaveLength(0);
    expect(prisma.creates).toHaveLength(0);
  });

  it('blocked caller → unauthorized (indistinguishable from no access)', async () => {
    const prisma = makePrisma({ blocked: [[CALLEE, CALLER]] });
    const { caller, io } = setup({ prisma });
    await caller.trigger('call:offer', offerPayload());
    expect(caller.emitted[0].payload.reason).toBe('unauthorized');
    expect(io.emitted).toHaveLength(0);
  });

  it('drops invalid callId (uppercase UUID) silently — no reject, no relay', async () => {
    const { io, caller } = setup();
    await caller.trigger('call:offer', offerPayload({ callId: 'AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE' }));
    expect(io.emitted).toHaveLength(0);
    expect(caller.emitted).toHaveLength(0);
  });

  it('drops a duplicate callId (already taken — §3.5.1)', async () => {
    const { io, caller } = setup();
    await caller.trigger('call:offer', offerPayload());
    await caller.trigger('call:offer', offerPayload());
    expect(io.sent(`user:${CALLEE}`, 'call:offer')).toHaveLength(1);
  });

  it('drops invalid media / missing senderIdentityKey / missing payload', async () => {
    const { io, caller } = setup();
    await caller.trigger('call:offer', offerPayload({ media: 'hologram' }));
    await caller.trigger('call:offer', offerPayload({ senderIdentityKey: undefined }));
    await caller.trigger('call:offer', offerPayload({ payload: '' }));
    await caller.trigger('call:offer', null);
    expect(io.emitted).toHaveLength(0);
  });

  it('drops oversized payload (> 64 KiB Base64) BEFORE auth — silently, no reject', async () => {
    const { io, caller } = setup();
    await caller.trigger(
      'call:offer',
      offerPayload({ payload: 'a'.repeat(MAX_PAYLOAD_B64_CHARS + 1) }),
    );
    expect(io.emitted).toHaveLength(0);
    expect(caller.emitted).toHaveLength(0);
  });

  it('drops an oversized senderIdentityKey — relay-datachannel guard (§3.1)', async () => {
    const { io, caller } = setup();
    await caller.trigger(
      'call:offer',
      offerPayload({ senderIdentityKey: 'a'.repeat(MAX_IDENTITY_KEY_B64_CHARS + 1) }),
    );
    expect(io.emitted).toHaveLength(0);
    expect(caller.emitted).toHaveLength(0);
  });

  it('DoS guard: bogus/unauthorized offers consume the rate limiter BEFORE the DB auth', async () => {
    const { io, caller } = setup();
    // 10 unauthorized offers (wrong convo) — each must consume the limiter,
    // otherwise a flood of random UUIDs would trigger ungated DB queries.
    for (let i = 0; i < 10; i++) {
      await caller.trigger('call:offer', offerPayload({ callId: uuidN(i + 1), conversationId: 'foreign' }));
    }
    // limiter now exhausted → an 11th, VALID offer is dropped before auth: no relay.
    await caller.trigger('call:offer', offerPayload({ callId: uuidN(11) }));
    expect(io.sent(`user:${CALLEE}`, 'call:offer')).toHaveLength(0);
  });

  it('rate-limits offers: max 10 per 60 s per user, 11th dropped, new window resets', async () => {
    let t = 1_000_000;
    const { io, caller } = setup({ now: () => t });
    for (let i = 0; i < 11; i++) {
      await caller.trigger('call:offer', offerPayload({ callId: uuidN(i + 1) }));
    }
    expect(io.sent(`user:${CALLEE}`, 'call:offer')).toHaveLength(10);
    // next window → allowed again
    t += 60_001;
    await caller.trigger('call:offer', offerPayload({ callId: uuidN(99) }));
    expect(io.sent(`user:${CALLEE}`, 'call:offer')).toHaveLength(11);
  });

  it('offline callee (empty room) → VoIP push with metadata only; online → no push', async () => {
    const { io, caller, pushes } = setup();
    // online callee
    await caller.trigger('call:offer', offerPayload());
    expect(pushes).toHaveLength(0);
    // offline callee
    io.rooms.delete(`user:${CALLEE}`);
    await caller.trigger('call:offer', offerPayload({ callId: CALL_ID_2, media: 'video' }));
    expect(pushes).toEqual([
      {
        calleeId: CALLEE,
        info: {
          callId: CALL_ID_2,
          fromUserId: CALLER,
          conversationId: CONVO,
          media: 'video',
        },
      },
    ]);
    // relay still goes to the (empty) room — device may reconnect in ring window
    expect(io.sent(`user:${CALLEE}`, 'call:offer')).toHaveLength(2);
  });
});

// --- ringing / answer / first-to-answer ------------------------------------------

describe('call:ringing', () => {
  it('callee → caller room with {callId, fromUserId}', async () => {
    const { io, caller, callee } = setup();
    await caller.trigger('call:offer', offerPayload());
    await callee.trigger('call:ringing', { callId: CALL_ID });
    expect(io.sent(`user:${CALLER}`, 'call:ringing')).toEqual([
      {
        room: `user:${CALLER}`,
        event: 'call:ringing',
        payload: { callId: CALL_ID, fromUserId: CALLEE },
      },
    ]);
  });

  it('dropped for unknown callId and for non-callee senders', async () => {
    const { io, caller, callee } = setup();
    await callee.trigger('call:ringing', { callId: CALL_ID }); // unknown call
    await caller.trigger('call:offer', offerPayload());
    await caller.trigger('call:ringing', { callId: CALL_ID }); // caller may not ring
    expect(io.sent(`user:${CALLER}`, 'call:ringing')).toHaveLength(0);
  });
});

describe('call:answer (first-to-answer, §3.4)', () => {
  async function ringingCall() {
    const s = setup();
    await s.caller.trigger('call:offer', offerPayload());
    return s;
  }

  it('relays the first answer to the caller and updates DB to answered', async () => {
    const { io, prisma, callee } = await ringingCall();
    await callee.trigger('call:answer', {
      callId: CALL_ID,
      payload: 'b64-encrypted-sdp-answer',
      senderIdentityKey: 'callee-ik',
    });
    await flush();
    expect(io.sent(`user:${CALLER}`, 'call:answer')).toEqual([
      {
        room: `user:${CALLER}`,
        event: 'call:answer',
        payload: {
          callId: CALL_ID,
          fromUserId: CALLEE,
          payload: 'b64-encrypted-sdp-answer',
          senderIdentityKey: 'callee-ik',
        },
      },
    ]);
    expect(prisma.updates).toHaveLength(1);
    expect(prisma.updates[0].where).toEqual({ id: CALL_ID });
    expect(prisma.updates[0].data.status).toBe('answered');
    expect(prisma.updates[0].data.answeredAt).toBeInstanceOf(Date);
  });

  it('notifies the OTHER callee devices with answered-elsewhere (not the answering socket)', async () => {
    const { callee } = await ringingCall();
    await callee.trigger('call:answer', {
      callId: CALL_ID,
      payload: 'p',
      senderIdentityKey: 'k',
    });
    // socket.to(room) → all sockets in the callee room EXCEPT the sender
    expect(callee.toEmitted).toEqual([
      {
        room: `user:${CALLEE}`,
        event: 'call:cancel',
        payload: { callId: CALL_ID, fromUserId: CALLEE, reason: 'answered-elsewhere' },
      },
    ]);
  });

  it('drops every answer after the first (race loser, §3.4.4)', async () => {
    const s = await ringingCall();
    const secondDevice = makeSocket(CALLEE, 'sock-callee-2');
    s.mod.attach(secondDevice as any);
    await s.callee.trigger('call:answer', { callId: CALL_ID, payload: 'p1', senderIdentityKey: 'k' });
    await secondDevice.trigger('call:answer', { callId: CALL_ID, payload: 'p2', senderIdentityKey: 'k' });
    expect(s.io.sent(`user:${CALLER}`, 'call:answer')).toHaveLength(1);
    expect(s.io.sent(`user:${CALLER}`, 'call:answer')[0].payload.payload).toBe('p1');
    expect(secondDevice.toEmitted).toHaveLength(0); // loser triggers no second cancel
  });

  it('drops answers from anyone but the callee (incl. the caller)', async () => {
    const { io, caller } = await ringingCall();
    await caller.trigger('call:answer', { callId: CALL_ID, payload: 'p', senderIdentityKey: 'k' });
    expect(io.sent(`user:${CALLER}`, 'call:answer')).toHaveLength(0);
  });

  it('drops answers with oversized/missing payload or missing identity key', async () => {
    const { io, callee } = await ringingCall();
    await callee.trigger('call:answer', { callId: CALL_ID, payload: '', senderIdentityKey: 'k' });
    await callee.trigger('call:answer', {
      callId: CALL_ID,
      payload: 'a'.repeat(MAX_PAYLOAD_B64_CHARS + 1),
      senderIdentityKey: 'k',
    });
    await callee.trigger('call:answer', { callId: CALL_ID, payload: 'p' });
    expect(io.sent(`user:${CALLER}`, 'call:answer')).toHaveLength(0);
  });
});

// --- ICE relay -------------------------------------------------------------------

describe('call:ice (trickle relay)', () => {
  it('relays caller→callee and callee→caller with fromUserId', async () => {
    const { io, caller, callee } = setup();
    await caller.trigger('call:offer', offerPayload());
    await caller.trigger('call:ice', { callId: CALL_ID, payload: 'cand-from-caller' });
    await callee.trigger('call:ice', { callId: CALL_ID, payload: 'cand-from-callee' });
    expect(io.sent(`user:${CALLEE}`, 'call:ice')).toEqual([
      {
        room: `user:${CALLEE}`,
        event: 'call:ice',
        payload: { callId: CALL_ID, fromUserId: CALLER, payload: 'cand-from-caller' },
      },
    ]);
    expect(io.sent(`user:${CALLER}`, 'call:ice')).toEqual([
      {
        room: `user:${CALLER}`,
        event: 'call:ice',
        payload: { callId: CALL_ID, fromUserId: CALLEE, payload: 'cand-from-callee' },
      },
    ]);
  });

  it('ignores unknown callId, third parties and oversized candidates', async () => {
    const { io, mod, caller } = setup();
    await caller.trigger('call:ice', { callId: CALL_ID, payload: 'x' }); // unknown call
    await caller.trigger('call:offer', offerPayload());
    const stranger = makeSocket(OTHER);
    mod.attach(stranger as any);
    await stranger.trigger('call:ice', { callId: CALL_ID, payload: 'x' });
    await caller.trigger('call:ice', {
      callId: CALL_ID,
      payload: 'a'.repeat(MAX_PAYLOAD_B64_CHARS + 1),
    });
    expect(io.sent(`user:${CALLEE}`, 'call:ice')).toHaveLength(0);
    expect(io.sent(`user:${CALLER}`, 'call:ice')).toHaveLength(0);
  });
});

// --- reject / cancel / hangup lifecycle -------------------------------------------

describe('call:reject (§3.4.5, §7.2)', () => {
  async function ringingCall() {
    const s = setup();
    await s.caller.trigger('call:offer', offerPayload());
    return s;
  }

  it('declined: relays reason to caller, persists status "declined", clears state', async () => {
    const { io, prisma, mod, callee } = await ringingCall();
    await callee.trigger('call:reject', { callId: CALL_ID, reason: 'declined' });
    await flush();
    expect(io.sent(`user:${CALLER}`, 'call:reject')[0].payload).toEqual({
      callId: CALL_ID,
      fromUserId: CALLEE,
      reason: 'declined',
    });
    expect(prisma.updates[0].data.status).toBe('declined');
    expect(prisma.updates[0].data.endedAt).toBeInstanceOf(Date);
    expect(mod.registry.has(CALL_ID)).toBe(false);
  });

  it('busy: relays reason "busy" but ALSO persists status "declined" (§7.2)', async () => {
    const { io, prisma, callee } = await ringingCall();
    await callee.trigger('call:reject', { callId: CALL_ID, reason: 'busy' });
    await flush();
    expect(io.sent(`user:${CALLER}`, 'call:reject')[0].payload.reason).toBe('busy');
    expect(prisma.updates[0].data.status).toBe('declined');
  });

  it('stops ringing on the other callee devices (answered-elsewhere)', async () => {
    const { callee } = await ringingCall();
    await callee.trigger('call:reject', { callId: CALL_ID, reason: 'declined' });
    expect(callee.toEmitted).toEqual([
      {
        room: `user:${CALLEE}`,
        event: 'call:cancel',
        payload: { callId: CALL_ID, fromUserId: CALLEE, reason: 'answered-elsewhere' },
      },
    ]);
  });

  it('normalizes an invalid reason to "declined"', async () => {
    const { io, callee } = await ringingCall();
    await callee.trigger('call:reject', { callId: CALL_ID, reason: 'whatever' });
    expect(io.sent(`user:${CALLER}`, 'call:reject')[0].payload.reason).toBe('declined');
  });

  it('drops reject from the caller and reject after answer (race, §3.4.4)', async () => {
    const s = await ringingCall();
    await s.caller.trigger('call:reject', { callId: CALL_ID, reason: 'declined' });
    expect(s.io.sent(`user:${CALLER}`, 'call:reject')).toHaveLength(0);
    await s.callee.trigger('call:answer', { callId: CALL_ID, payload: 'p', senderIdentityKey: 'k' });
    await s.callee.trigger('call:reject', { callId: CALL_ID, reason: 'declined' });
    expect(s.io.sent(`user:${CALLER}`, 'call:reject')).toHaveLength(0);
  });
});

describe('call:cancel (Caller, vor Annahme)', () => {
  it('relays reason "cancelled" to the callee room and persists status "missed"', async () => {
    const { io, prisma, mod, caller } = setup();
    await caller.trigger('call:offer', offerPayload());
    await caller.trigger('call:cancel', { callId: CALL_ID });
    await flush();
    expect(io.sent(`user:${CALLEE}`, 'call:cancel')[0].payload).toEqual({
      callId: CALL_ID,
      fromUserId: CALLER,
      reason: 'cancelled',
    });
    expect(prisma.updates[0].data.status).toBe('missed');
    expect(mod.registry.has(CALL_ID)).toBe(false);
  });

  it('drops cancel from the callee and cancel after answer', async () => {
    const { io, caller, callee } = setup();
    await caller.trigger('call:offer', offerPayload());
    await callee.trigger('call:cancel', { callId: CALL_ID });
    expect(io.sent(`user:${CALLEE}`, 'call:cancel')).toHaveLength(0);
    await callee.trigger('call:answer', { callId: CALL_ID, payload: 'p', senderIdentityKey: 'k' });
    await caller.trigger('call:cancel', { callId: CALL_ID });
    expect(io.sent(`user:${CALLEE}`, 'call:cancel')).toHaveLength(0);
  });
});

describe('call:hangup (§7.2 status transitions)', () => {
  async function answeredCall() {
    const s = setup();
    await s.caller.trigger('call:offer', offerPayload());
    await s.callee.trigger('call:answer', { callId: CALL_ID, payload: 'p', senderIdentityKey: 'k' });
    await flush();
    s.prisma.updates.length = 0; // drop the 'answered' update for clean asserts
    return s;
  }

  it('after answer without reason → status "completed", relay WITHOUT reason field', async () => {
    const { io, prisma, mod, caller } = await answeredCall();
    await caller.trigger('call:hangup', { callId: CALL_ID });
    await flush();
    const relayed = io.sent(`user:${CALLEE}`, 'call:hangup');
    expect(relayed[0].payload).toEqual({ callId: CALL_ID, fromUserId: CALLER });
    expect(relayed[0].payload).not.toHaveProperty('reason');
    expect(prisma.updates[0].data.status).toBe('completed');
    expect(prisma.updates[0].data.endedAt).toBeInstanceOf(Date);
    expect(mod.registry.has(CALL_ID)).toBe(false);
  });

  it('reason "failed" → status "failed" and reason relayed (works from either side)', async () => {
    const { io, prisma, callee } = await answeredCall();
    await callee.trigger('call:hangup', { callId: CALL_ID, reason: 'failed' });
    await flush();
    expect(io.sent(`user:${CALLER}`, 'call:hangup')[0].payload).toEqual({
      callId: CALL_ID,
      fromUserId: CALLEE,
      reason: 'failed',
    });
    expect(prisma.updates[0].data.status).toBe('failed');
  });

  it('reason "failed" BEFORE answer also → "failed" (ICE-Fail-Teardown)', async () => {
    const { prisma, caller } = setup();
    await caller.trigger('call:offer', offerPayload());
    await flush();
    await caller.trigger('call:hangup', { callId: CALL_ID, reason: 'failed' });
    await flush();
    expect(prisma.updates[0].data.status).toBe('failed');
  });

  it('ignores hangup for unknown callId and from third parties', async () => {
    const { io, mod, caller } = setup();
    await caller.trigger('call:hangup', { callId: CALL_ID }); // unknown
    await caller.trigger('call:offer', offerPayload());
    const stranger = makeSocket(OTHER);
    mod.attach(stranger as any);
    await stranger.trigger('call:hangup', { callId: CALL_ID });
    expect(io.sent(`user:${CALLEE}`, 'call:hangup')).toHaveLength(0);
    expect(mod.registry.has(CALL_ID)).toBe(true); // call untouched
  });
});

// --- renegotiate (§16 — Audio→Video-Upgrade, ephemerer Blind-Relay) -----------------

describe('call:renegotiate (§16.2)', () => {
  /** setup + registered call (offer relayed, call in registry) */
  async function activeCall(opts: Parameters<typeof setup>[0] = {}) {
    const s = setup(opts);
    await s.caller.trigger('call:offer', offerPayload());
    await flush();
    s.io.emitted.length = 0; // drop the offer relay for clean asserts
    s.prisma.creates.length = 0;
    s.prisma.updates.length = 0;
    return s;
  }

  it('relays kind:"offer" to the callee room with SERVER-set fromUserId (spoof ignored)', async () => {
    const { io, caller } = await activeCall();
    await caller.trigger('call:renegotiate', {
      callId: CALL_ID,
      kind: 'offer',
      payload: 'b64-reneg-offer',
      fromUserId: 'evil-spoof', // client-supplied → MUST be overridden from JWT
    });
    expect(io.sent(`user:${CALLEE}`, 'call:renegotiate')).toEqual([
      {
        room: `user:${CALLEE}`,
        event: 'call:renegotiate',
        payload: {
          callId: CALL_ID,
          fromUserId: CALLER,
          kind: 'offer',
          payload: 'b64-reneg-offer',
        },
      },
    ]);
  });

  it('relays kind:"answer" from the callee to the caller room (both directions work)', async () => {
    const { io, callee } = await activeCall();
    await callee.trigger('call:renegotiate', {
      callId: CALL_ID,
      kind: 'answer',
      payload: 'b64-reneg-answer',
    });
    expect(io.sent(`user:${CALLER}`, 'call:renegotiate')).toEqual([
      {
        room: `user:${CALLER}`,
        event: 'call:renegotiate',
        payload: {
          callId: CALL_ID,
          fromUserId: CALLEE,
          kind: 'answer',
          payload: 'b64-reneg-answer',
        },
      },
    ]);
  });

  it('drops unknown callId and non-participant senders — no relay (§16.2.1–2)', async () => {
    const { io, mod, caller } = await activeCall();
    // unknown callId
    await caller.trigger('call:renegotiate', { callId: CALL_ID_2, kind: 'offer', payload: 'p' });
    // third party on a known call
    const stranger = makeSocket(OTHER);
    mod.attach(stranger as any);
    await stranger.trigger('call:renegotiate', { callId: CALL_ID, kind: 'offer', payload: 'p' });
    expect(io.emitted.filter((e) => e.event === 'call:renegotiate')).toHaveLength(0);
  });

  it('validates kind: only "offer"/"answer" pass (§16.2.3)', async () => {
    const { io, caller } = await activeCall();
    for (const kind of ['pranswer', 'OFFER', '', null, undefined, 42, {}]) {
      await caller.trigger('call:renegotiate', { callId: CALL_ID, kind, payload: 'p' });
    }
    expect(io.emitted.filter((e) => e.event === 'call:renegotiate')).toHaveLength(0);
    await caller.trigger('call:renegotiate', { callId: CALL_ID, kind: 'answer', payload: 'p' });
    expect(io.sent(`user:${CALLEE}`, 'call:renegotiate')).toHaveLength(1);
  });

  it('drops empty/non-string/oversized payload (64 KiB cap, §16.2.4)', async () => {
    const { io, caller } = await activeCall();
    for (const payload of ['', null, undefined, 7, 'a'.repeat(MAX_PAYLOAD_B64_CHARS + 1)]) {
      await caller.trigger('call:renegotiate', { callId: CALL_ID, kind: 'offer', payload });
    }
    expect(io.emitted.filter((e) => e.event === 'call:renegotiate')).toHaveLength(0);
    // exactly at the cap is fine
    await caller.trigger('call:renegotiate', {
      callId: CALL_ID,
      kind: 'offer',
      payload: 'a'.repeat(MAX_PAYLOAD_B64_CHARS),
    });
    expect(io.sent(`user:${CALLEE}`, 'call:renegotiate')).toHaveLength(1);
  });

  it('rate-limits: max 20 per 60 s per user, 21st dropped, new window resets (§16.2.5)', async () => {
    let t = 1_000_000;
    const s = await activeCall({ now: () => t });
    for (let i = 0; i < 21; i++) {
      await s.caller.trigger('call:renegotiate', { callId: CALL_ID, kind: 'offer', payload: 'p' });
    }
    expect(s.io.sent(`user:${CALLEE}`, 'call:renegotiate')).toHaveLength(20);
    t += 60_001;
    await s.caller.trigger('call:renegotiate', { callId: CALL_ID, kind: 'offer', payload: 'p' });
    expect(s.io.sent(`user:${CALLEE}`, 'call:renegotiate')).toHaveLength(21);
  });

  it('is fully ephemeral: no DB writes, no registry mutation (§16.2)', async () => {
    const { io, prisma, mod, caller } = await activeCall();
    await caller.trigger('call:renegotiate', { callId: CALL_ID, kind: 'offer', payload: 'p' });
    await flush();
    expect(prisma.creates).toHaveLength(0);
    expect(prisma.updates).toHaveLength(0);
    expect(prisma.messages).toHaveLength(0);
    expect(mod.registry.has(CALL_ID)).toBe(true); // call untouched
    expect(io.sent(`user:${CALLEE}`, 'call:renegotiate')).toHaveLength(1);
  });

  it('never logs the payload (E2E blindness, §3.5/§16.2)', async () => {
    const io = makeIo();
    const prisma = makePrisma();
    const logs: string[] = [];
    const mod = createCallModule({
      io: io as any,
      prisma,
      log: (tag: string, msg: string) => void logs.push(`${tag} ${msg}`),
    });
    const caller = makeSocket(CALLER);
    mod.attach(caller as any);
    const callee = makeSocket(CALLEE, 'sock-callee-1');
    mod.attach(callee as any);
    io.rooms.set(`user:${CALLEE}`, new Set(['sock-callee-1']));

    const secret = 'TOP-SECRET-E2E-SDP-BLOB';
    await caller.trigger('call:offer', offerPayload({ payload: secret }));
    await caller.trigger('call:renegotiate', { callId: CALL_ID, kind: 'offer', payload: secret });
    await callee.trigger('call:renegotiate', { callId: CALL_ID, kind: 'answer', payload: secret });
    await flush();

    expect(logs.length).toBeGreaterThan(0); // handler DID log metadata
    for (const line of logs) expect(line).not.toContain(secret);
  });
});

// --- registry + backstop sweep ------------------------------------------------------

describe('createCallRegistry', () => {
  let t: number;
  let reg: ReturnType<typeof createCallRegistry>;
  const META = { callerId: CALLER, calleeId: CALLEE, conversationId: CONVO, media: 'audio' };

  beforeEach(() => {
    t = 1_000_000;
    reg = createCallRegistry({ now: () => t });
  });

  it('register is first-come-first-served per callId', () => {
    expect(reg.register(CALL_ID, META)).toBe(true);
    expect(reg.register(CALL_ID, META)).toBe(false);
    expect(reg.size).toBe(1);
  });

  it('answer: only the first socket wins and answeredAtMs is recorded (§15.3)', () => {
    reg.register(CALL_ID, META);
    t += 4_000;
    expect(reg.answer(CALL_ID, 'sock-1')).toBe(true);
    expect(reg.answer(CALL_ID, 'sock-2')).toBe(false);
    expect(reg.get(CALL_ID)?.answeredBySocketId).toBe('sock-1');
    expect(reg.get(CALL_ID)?.answeredAtMs).toBe(t); // Dauer-Basis für den Call-Log
    expect(reg.answer('unknown', 'sock-1')).toBe(false);
  });

  it('pendingOffersFor returns unanswered buffered offers for a callee, excludes answered (§8)', () => {
    reg.register(CALL_ID, { ...META, payload: 'ct-1', senderIdentityKey: 'idk-1' });
    reg.register(CALL_ID_2, { ...META, payload: 'ct-2', senderIdentityKey: 'idk-2' });
    reg.answer(CALL_ID_2, 'sock-x'); // beantwortet → nicht mehr nachliefern
    expect(reg.pendingOffersFor(CALLEE)).toEqual([
      { callId: CALL_ID, conversationId: CONVO, fromUserId: CALLER, media: 'audio', payload: 'ct-1', senderIdentityKey: 'idk-1' },
    ]);
    expect(reg.pendingOffersFor('someone-else')).toEqual([]);
  });

  it('pendingOffersFor ignores calls registered without a buffered payload', () => {
    reg.register(CALL_ID, META); // kein payload → nichts nachzuliefern
    expect(reg.pendingOffersFor(CALLEE)).toEqual([]);
  });

  it('sweepUnanswered removes only stale unanswered calls (>= 60 s) and returns their metadata (§15.3)', () => {
    reg.register(CALL_ID, META); // will go stale
    t += 30_000;
    reg.register(CALL_ID_2, META); // fresh
    t += 30_000; // CALL_ID now 60 s old, CALL_ID_2 30 s old
    const missed = reg.sweepUnanswered();
    expect(missed).toEqual([
      {
        callId: CALL_ID,
        callerId: CALLER,
        calleeId: CALLEE,
        conversationId: CONVO,
        media: 'audio',
      },
    ]);
    expect(reg.has(CALL_ID)).toBe(false);
    expect(reg.has(CALL_ID_2)).toBe(true);
  });

  it('sweepUnanswered never removes answered calls', () => {
    reg.register(CALL_ID, META);
    reg.answer(CALL_ID, 'sock-1');
    t += 120_000;
    expect(reg.sweepUnanswered()).toEqual([]);
    expect(reg.has(CALL_ID)).toBe(true);
  });
});

describe('module sweep (server backstop §3.5/§7.2)', () => {
  it('finalizes stale ringing calls as "missed" in the DB and clears state', async () => {
    let t = 1_000_000;
    const { prisma, mod, caller } = setup({ now: () => t });
    await caller.trigger('call:offer', offerPayload());
    await flush();
    t += 60_000;
    mod.sweep();
    await flush();
    expect(prisma.updates).toHaveLength(1);
    expect(prisma.updates[0]).toMatchObject({
      where: { id: CALL_ID },
      data: { status: 'missed' },
    });
    expect(mod.registry.has(CALL_ID)).toBe(false);
  });

  it('does nothing while the ring window is still open', async () => {
    let t = 1_000_000;
    const { prisma, mod, caller } = setup({ now: () => t });
    await caller.trigger('call:offer', offerPayload());
    await flush();
    t += 59_999;
    mod.sweep();
    await flush();
    expect(prisma.updates).toHaveLength(0);
    expect(mod.registry.has(CALL_ID)).toBe(true);
  });

  it('survives DB failures (fire-and-forget persist)', async () => {
    let t = 1_000_000;
    const prisma = makePrisma();
    prisma.call.update = async () => {
      throw Object.assign(new Error('table missing'), { code: 'P2021' });
    };
    const { mod, caller } = setup({ prisma, now: () => t });
    await caller.trigger('call:offer', offerPayload());
    t += 60_000;
    expect(() => mod.sweep()).not.toThrow();
    await flush();
  });
});

// --- Call-Log-Chat-Einträge (§15) ------------------------------------------------

describe('Call-Log-Chat-Einträge (§15.2/§15.3)', () => {
  const CONTENT_KEYS = ['callId', 'durationSec', 'endedBy', 'kind', 'media', 'outcome'];

  function logContent(prisma: ReturnType<typeof makePrisma>, i = 0) {
    return JSON.parse(prisma.messages[i].data.content);
  }

  it('completed via hangup (callee legt auf): Message-Row + durationSec + endedBy "callee"', async () => {
    let t = 1_000_000;
    const { io, prisma, caller, callee } = setup({ now: () => t });
    await caller.trigger('call:offer', offerPayload());
    t += 5_000; // Ring-Phase zählt NICHT zur Dauer
    await callee.trigger('call:answer', { callId: CALL_ID, payload: 'p', senderIdentityKey: 'k' });
    t += 134_000; // 134 s Gespräch
    await callee.trigger('call:hangup', { callId: CALL_ID });
    await flush();

    expect(prisma.messages).toHaveLength(1);
    const data = prisma.messages[0].data;
    expect(data).toMatchObject({
      conversationId: CONVO,
      senderId: CALLER, // IMMER callerId (§15.2), auch wenn der Callee auflegt
      type: 'TEXT',
      contentType: 'system',
    });
    expect(JSON.parse(data.content)).toEqual({
      kind: 'call',
      callId: CALL_ID,
      media: 'audio',
      outcome: 'completed',
      durationSec: 134,
      endedBy: 'callee',
    });
    // Call-Row bekommt endedBy im selben Update wie status/endedAt
    const callUpdate = prisma.updates.find((u: any) => u.data.status === 'completed');
    expect(callUpdate.data.endedBy).toBe('callee');
  });

  it('completed via hangup (caller legt auf): endedBy "caller"; rundet die Dauer', async () => {
    let t = 1_000_000;
    const { prisma, caller, callee } = setup({ now: () => t });
    await caller.trigger('call:offer', offerPayload({ media: 'video' }));
    await callee.trigger('call:answer', { callId: CALL_ID, payload: 'p', senderIdentityKey: 'k' });
    t += 90_499; // → round(90.499) = 90
    await caller.trigger('call:hangup', { callId: CALL_ID });
    await flush();
    expect(logContent(prisma)).toEqual({
      kind: 'call',
      callId: CALL_ID,
      media: 'video',
      outcome: 'completed',
      durationSec: 90,
      endedBy: 'caller',
    });
    expect(prisma.updates.find((u: any) => u.data.status === 'completed').data.endedBy).toBe('caller');
  });

  it('failed via hangup: durationSec null (auch NACH Answer), endedBy = Seite des Senders', async () => {
    const { prisma, caller, callee } = setup();
    await caller.trigger('call:offer', offerPayload());
    await callee.trigger('call:answer', { callId: CALL_ID, payload: 'p', senderIdentityKey: 'k' });
    await callee.trigger('call:hangup', { callId: CALL_ID, reason: 'failed' });
    await flush();
    expect(logContent(prisma)).toEqual({
      kind: 'call',
      callId: CALL_ID,
      media: 'audio',
      outcome: 'failed',
      durationSec: null,
      endedBy: 'callee',
    });
    expect(prisma.updates.find((u: any) => u.data.status === 'failed').data.endedBy).toBe('callee');
  });

  it('declined via reject: outcome "declined", durationSec null, endedBy "callee" (auch bei busy)', async () => {
    for (const reason of ['declined', 'busy']) {
      const { prisma, caller, callee } = setup();
      await caller.trigger('call:offer', offerPayload());
      await callee.trigger('call:reject', { callId: CALL_ID, reason });
      await flush();
      expect(logContent(prisma)).toEqual({
        kind: 'call',
        callId: CALL_ID,
        media: 'audio',
        outcome: 'declined',
        durationSec: null,
        endedBy: 'callee',
      });
      expect(prisma.updates.find((u: any) => u.data.status === 'declined').data.endedBy).toBe('callee');
    }
  });

  it('missed via cancel: endedBy "caller"', async () => {
    const { prisma, caller } = setup();
    await caller.trigger('call:offer', offerPayload());
    await caller.trigger('call:cancel', { callId: CALL_ID });
    await flush();
    expect(logContent(prisma)).toEqual({
      kind: 'call',
      callId: CALL_ID,
      media: 'audio',
      outcome: 'missed',
      durationSec: null,
      endedBy: 'caller',
    });
    expect(prisma.updates.find((u: any) => u.data.status === 'missed').data.endedBy).toBe('caller');
  });

  it('missed via sweep (Backstop): endedBy null, Call-Update OHNE endedBy', async () => {
    let t = 1_000_000;
    const { prisma, mod, caller } = setup({ now: () => t });
    await caller.trigger('call:offer', offerPayload());
    await flush();
    t += 60_000;
    mod.sweep();
    await flush();
    expect(logContent(prisma)).toEqual({
      kind: 'call',
      callId: CALL_ID,
      media: 'audio',
      outcome: 'missed',
      durationSec: null,
      endedBy: null,
    });
    // Sweep setzt kein endedBy auf der Call-Row (niemand hat aktiv beendet)
    const callUpdate = prisma.updates.find((u: any) => u.data.status === 'missed');
    expect(callUpdate.data).not.toHaveProperty('endedBy');
  });

  it('hangup ohne reason VOR Answer (defensiv) → outcome "missed"', async () => {
    const { prisma, caller } = setup();
    await caller.trigger('call:offer', offerPayload());
    await caller.trigger('call:hangup', { callId: CALL_ID });
    await flush();
    expect(logContent(prisma).outcome).toBe('missed');
    expect(logContent(prisma).durationSec).toBe(null);
    expect(logContent(prisma).endedBy).toBe('caller');
  });

  it('emit message:new an BEIDE User-Rooms, NICHT an den Conversation-Room; payload = Row + media []', async () => {
    const { io, prisma, caller, callee } = setup();
    await caller.trigger('call:offer', offerPayload());
    await callee.trigger('call:reject', { callId: CALL_ID, reason: 'declined' });
    await flush();

    const toCaller = io.sent(`user:${CALLER}`, 'message:new');
    const toCallee = io.sent(`user:${CALLEE}`, 'message:new');
    expect(toCaller).toHaveLength(1);
    expect(toCallee).toHaveLength(1);
    expect(io.sent(`conversation:${CONVO}`, 'message:new')).toHaveLength(0); // keine Doppel-Delivery

    const p = toCaller[0].payload;
    expect(toCallee[0].payload).toEqual(p); // identische Row für beide Seiten
    expect(p.id).toBe('msg-1'); // DB-id, kein tempId
    expect(p.createdAt).toBeInstanceOf(Date);
    expect(p.contentType).toBe('system');
    expect(p.senderId).toBe(CALLER);
    expect(p.media).toEqual([]);
    expect(p).not.toHaveProperty('tempId');
    expect(p).not.toHaveProperty('x3dh');
    expect(p).not.toHaveProperty('encMediaKey');
    expect(JSON.parse(p.content).kind).toBe('call');
  });

  it('Conversation-Seiteneffekte: lastMessageAt + Auto-Unhide; KEIN unreadCount, KEINE Receipts', async () => {
    const { prisma, caller } = setup();
    await caller.trigger('call:offer', offerPayload());
    await caller.trigger('call:cancel', { callId: CALL_ID });
    await flush();

    expect(prisma.convoUpdates).toHaveLength(1);
    expect(prisma.convoUpdates[0]).toEqual({
      where: { id: CONVO },
      data: { lastMessageAt: expect.any(Date) },
    });
    // Auto-Unhide wie der REST-Send-Pfad — und der EINZIGE participant-Write:
    // kein unreadCount-Increment (§15.2)
    expect(prisma.participantUpdates).toHaveLength(1);
    expect(prisma.participantUpdates[0]).toEqual({
      where: { conversationId: CONVO, leftAt: null, hiddenAt: { not: null } },
      data: { hiddenAt: null },
    });
  });

  it('E2E-Hygiene: content enthält EXAKT die 6 Contract-Felder und NIE das Signaling-payload', async () => {
    const { prisma, caller, callee } = setup();
    await caller.trigger('call:offer', offerPayload());
    await callee.trigger('call:answer', { callId: CALL_ID, payload: 'b64-secret-answer', senderIdentityKey: 'k' });
    await callee.trigger('call:hangup', { callId: CALL_ID });
    await flush();

    const raw = prisma.messages[0].data.content as string;
    expect(Object.keys(JSON.parse(raw)).sort()).toEqual(CONTENT_KEYS);
    expect(raw).not.toContain('b64-encrypted-sdp-offer');
    expect(raw).not.toContain('b64-secret-answer');
    expect(raw).not.toContain('b64-identity-key');
    // keine MessageRecipient-/Receipt-Erzeugung im Log-Pfad: das Fake-Prisma
    // hat diese Modelle gar nicht — ein Zugriff würde den persist()-Chain
    // rejecten und die Message-Row wäre trotzdem da, aber convoUpdates leer.
    expect(prisma.convoUpdates).toHaveLength(1);
  });

  it('genau EIN Log-Eintrag pro Call (Registry-Guard): Doppel-hangup erzeugt keinen zweiten', async () => {
    const { prisma, caller, callee } = setup();
    await caller.trigger('call:offer', offerPayload());
    await callee.trigger('call:answer', { callId: CALL_ID, payload: 'p', senderIdentityKey: 'k' });
    await caller.trigger('call:hangup', { callId: CALL_ID });
    await callee.trigger('call:hangup', { callId: CALL_ID }); // Race: Gegenstelle legt auch auf
    await flush();
    expect(prisma.messages).toHaveLength(1);
  });

  it('Message-Create ist unabhängig vom Call-Update: Call-Update-Fehler verhindert den Log nicht', async () => {
    const prisma = makePrisma();
    prisma.call.update = async () => {
      throw Object.assign(new Error('table missing'), { code: 'P2021' });
    };
    const { caller, callee } = setup({ prisma });
    await caller.trigger('call:offer', offerPayload());
    await callee.trigger('call:reject', { callId: CALL_ID, reason: 'declined' });
    await flush();
    expect(prisma.messages).toHaveLength(1);
    expect(logContent(prisma).outcome).toBe('declined');
  });

  it('Log-DB-Fehler crasht das Signaling nicht (fire-and-forget)', async () => {
    const prisma = makePrisma();
    prisma.message.create = async () => {
      throw Object.assign(new Error('table missing'), { code: 'P2021' });
    };
    const { io, caller, callee } = setup({ prisma });
    await caller.trigger('call:offer', offerPayload());
    await expect(
      callee.trigger('call:reject', { callId: CALL_ID, reason: 'declined' }),
    ).resolves.toBeUndefined();
    await flush();
    // Signaling-Relay lief trotzdem
    expect(io.sent(`user:${CALLER}`, 'call:reject')).toHaveLength(1);
    expect(io.sent(`user:${CALLER}`, 'message:new')).toHaveLength(0);
  });

  it('KEIN Log-Eintrag beim unauthorized-Reject in call:offer (keine Call-Row)', async () => {
    const { prisma, caller } = setup();
    await caller.trigger('call:offer', offerPayload({ conversationId: 'nope' }));
    await flush();
    expect(prisma.messages).toHaveLength(0);
  });
});
