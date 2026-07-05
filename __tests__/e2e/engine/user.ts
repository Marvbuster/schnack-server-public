/**
 * Layer-2 Engine — ReferenceUser: a KAT-verified ECDH actor against the real server.
 *
 * Each ReferenceUser registers a FRESH account (unique-suffix email) so runs never
 * collide and no DB wipe is needed. The server-issued JWT is used verbatim for both
 * REST and the Socket.io handshake (never sign tokens locally → no JWT_SECRET issue).
 *
 * Crypto is the active legacy-ECDH path: a peer's identity pubkey (from the PreKey
 * bundle) is all that is needed to derive the symmetric key. Peer keys are cached and
 * (re)fetched on demand — the engine for the re-register / refetch-on-fail scenarios.
 */
import { io, type Socket } from 'socket.io-client';
import crypto from 'node:crypto';
import { api, BASE_URL } from './server';
import { createUserViaInvite } from '../../helpers/invite';
import {
  generateIdentityKeyPair,
  b64,
  encryptFor,
  decryptFrom,
  encryptMediaKey,
  decryptMediaKey,
  type KeyPair,
} from './crypto';

export interface RegisteredUser {
  id: string;
  email: string;
  name: string;
}

export interface PreKeyBundleDTO {
  userId: string;
  identityKey: string;
  identitySigningKey: string;
  signedPreKey: string;
  signedPreKeyId: number;
  signedPreKeySig: string;
  oneTimePreKey?: { keyId: number; publicKey: string } | null;
}

interface BufferedEvent {
  name: string;
  payload: any;
  ts: number;
}

/** A registered, key-published, socket-connected reference actor. */
export class ReferenceUser {
  readonly role: string;
  readonly email: string;
  id = '';
  token = '';

  /** Own identity key pair (raw X25519, Base64). identityKey == identity.pubB64. */
  identity: KeyPair;

  private socket: Socket | null = null;
  private eventLog: BufferedEvent[] = [];
  /** peerId -> peer identity pubkey (Base64), cached after fetchBundle. */
  private peerKeys = new Map<string, string>();

  constructor(role: string, runId: string) {
    this.role = role;
    this.email = `e2e-${role}-${runId}@test.de`;
    this.identity = generateIdentityKeyPair();
  }

  // ---- Registration ----

  /**
   * Create the account via the invite flow → stores id + server-issued JWT.
   *
   * Registrierung ist invite-only (/api/auth/register → 403), daher legt der geteilte
   * Helper eine Invite-Zeile an, löst sie ein und loggt ein. Das Token stammt weiterhin
   * vom Server (kein lokales Signieren → kein JWT_SECRET-Mismatch).
   */
  async register(password = 'TestPass123'): Promise<RegisteredUser> {
    const created = await createUserViaInvite(BASE_URL, {
      email: this.email,
      password,
      name: this.role,
    });
    this.id = created.user.id;
    this.token = created.token;
    return created.user as RegisteredUser;
  }

  /**
   * Re-register a brand-new identity for the SAME login is not possible (email is
   * unique); the production "re-register mid-conversation" bug is reproduced by
   * rotateIdentity() (new key pair + re-upload) — the peer keeps a stale cached pubkey
   * until it refetches. Returns the new identity pubkey.
   */
  rotateIdentity(): string {
    this.identity = generateIdentityKeyPair();
    return this.identity.pubB64;
  }

  // ---- Key publication ----

  /**
   * POST /api/keys/bundle — publish the PreKeyBundle.
   * identityKey is what matters for ECDH; identitySigningKey is left '' (legacy/active
   * path ignores it). signedPreKeySig is a non-empty placeholder (server never verifies;
   * forced-ECDH ignores it). A small OTP pool is uploaded for completeness.
   */
  async uploadKeys(opts: { otpCount?: number; identitySigningKey?: string } = {}): Promise<void> {
    const otpCount = opts.otpCount ?? 5;
    const spk = generateIdentityKeyPair();
    const oneTimePreKeys = Array.from({ length: otpCount }, (_, i) => ({
      keyId: i + 1,
      publicKey: generateIdentityKeyPair().pubB64,
    }));
    await api('/api/keys/bundle', {
      method: 'POST',
      token: this.token,
      body: {
        identityKey: this.identity.pubB64,
        identitySigningKey: opts.identitySigningKey ?? '',
        signedPreKey: spk.pubB64,
        signedPreKeyId: 1,
        signedPreKeySig: b64(crypto.randomBytes(64)),
        oneTimePreKeys,
      },
    });
  }

  // ---- Peer key lookup ----

  /** GET /api/keys/bundle/[peerId] — fetch + cache the peer identity pubkey. */
  async fetchBundle(peerId: string): Promise<PreKeyBundleDTO> {
    const bundle = await api<PreKeyBundleDTO>(`/api/keys/bundle/${peerId}`, { token: this.token });
    this.peerKeys.set(peerId, bundle.identityKey);
    return bundle;
  }

  /** POST /api/keys/bundle/[peerId]/claim — consumes one OTP (X3DH path; ECDH ignores it). */
  async claimBundle(peerId: string): Promise<PreKeyBundleDTO> {
    const bundle = await api<PreKeyBundleDTO>(`/api/keys/bundle/${peerId}/claim`, {
      method: 'POST',
      token: this.token,
    });
    this.peerKeys.set(peerId, bundle.identityKey);
    return bundle;
  }

  /** Invalidate a cached peer key (refetch-on-fail per encryption-strategy.md §4). */
  invalidatePeer(peerId: string): void {
    this.peerKeys.delete(peerId);
  }

  /** Cached peer identity pubkey, fetching the bundle if not yet known. */
  async peerIdentityKey(peerId: string): Promise<string> {
    if (this.id === peerId) return this.identity.pubB64; // own copy
    const cached = this.peerKeys.get(peerId);
    if (cached) return cached;
    const bundle = await this.fetchBundle(peerId);
    return bundle.identityKey;
  }

  // ---- Message crypto (peer-keyed, cached) ----

  async encryptMessageFor(peerId: string, text: string): Promise<string> {
    const peerPub = await this.peerIdentityKey(peerId);
    return encryptFor(this.identity.privB64, peerPub, text);
  }

  async decryptMessageFrom(senderId: string, wireB64: string): Promise<string> {
    const senderPub = await this.peerIdentityKey(senderId);
    return decryptFrom(this.identity.privB64, senderPub, wireB64);
  }

  /**
   * Decrypt with the refetch-on-fail safety net (encryption-strategy.md §4):
   * on failure, invalidate the cached peer key, refetch once, retry. Throws if the
   * second attempt also fails. Models the production self-heal for re-registration.
   */
  async decryptMessageWithRefetch(senderId: string, wireB64: string): Promise<string> {
    try {
      return await this.decryptMessageFrom(senderId, wireB64);
    } catch {
      this.invalidatePeer(senderId);
      await this.fetchBundle(senderId);
      return await this.decryptMessageFrom(senderId, wireB64);
    }
  }

  async encryptMediaKeyFor(peerId: string, rawKey: Buffer): Promise<string> {
    const peerPub = await this.peerIdentityKey(peerId);
    return encryptMediaKey(this.identity.privB64, peerPub, rawKey);
  }

  async decryptMediaKeyFrom(senderId: string, encB64: string): Promise<Buffer> {
    const senderPub = await this.peerIdentityKey(senderId);
    return decryptMediaKey(this.identity.privB64, senderPub, encB64);
  }

  // ---- Socket.io ----

  /** Connect a Socket.io client using the server-issued token; resolves on 'connect'. */
  async connectSocket(timeoutMs = 5000): Promise<void> {
    if (this.socket?.connected) return;
    const socket = io(BASE_URL, {
      path: '/socket.io/',
      transports: ['websocket'],
      auth: { token: this.token },
      reconnection: false,
      forceNew: true,
    });
    this.socket = socket;
    // Catch-all so events that arrive BEFORE waitForEvent is called are not lost.
    socket.onAny((name: string, payload: any) => {
      this.eventLog.push({ name, payload, ts: Date.now() });
    });
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`socket connect timeout for ${this.role}`)), timeoutMs);
      socket.once('connect', () => {
        clearTimeout(t);
        resolve();
      });
      socket.once('connect_error', (err: Error) => {
        clearTimeout(t);
        reject(err);
      });
    });
  }

  /** Join a conversation room (server also auto-joins active rooms on connect). */
  joinConversation(conversationId: string): void {
    this.socket?.emit('conversation:join', conversationId);
  }

  emit(event: string, payload?: unknown): void {
    if (!this.socket) throw new Error(`${this.role}: socket not connected`);
    this.socket.emit(event, payload);
  }

  /**
   * Resolve with the first buffered-or-future event matching name + predicate.
   * Polls the event log (no fixed sleeps); rejects after timeoutMs. `since` lets a
   * caller ignore events older than a captured timestamp (see eventCursor()).
   */
  waitForEvent<T = any>(
    name: string,
    predicate: (payload: T) => boolean = () => true,
    timeoutMs = 5000,
    since = 0,
  ): Promise<T> {
    const found = this.eventLog.find((e) => e.name === name && e.ts >= since && predicate(e.payload));
    if (found) return Promise.resolve(found.payload as T);
    return new Promise<T>((resolve, reject) => {
      const deadline = Date.now() + timeoutMs;
      const tick = () => {
        const hit = this.eventLog.find((e) => e.name === name && e.ts >= since && predicate(e.payload));
        if (hit) return resolve(hit.payload as T);
        if (Date.now() > deadline) {
          return reject(new Error(`${this.role}: timeout waiting for '${name}' after ${timeoutMs}ms`));
        }
        setTimeout(tick, 25);
      };
      tick();
    });
  }

  /** Timestamp cursor — pass to waitForEvent(since) to only match events after now. */
  eventCursor(): number {
    return Date.now();
  }

  /** All buffered events of a given name (for assertions on counts/absence). */
  events(name?: string): BufferedEvent[] {
    return name ? this.eventLog.filter((e) => e.name === name) : [...this.eventLog];
  }

  disconnect(): void {
    this.socket?.removeAllListeners();
    this.socket?.disconnect();
    this.socket = null;
  }
}

/** Convenience: a short random run id for unique-suffix emails. */
export function freshRunId(): string {
  return `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
}
