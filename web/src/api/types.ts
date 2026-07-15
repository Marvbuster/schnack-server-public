// DTOs — Feldnamen EXAKT wie der Server sie serialisiert (§3/§4 + Bestands-Routen).
// KEINE Umbenennung; case-sensitive. Quelle: schnack-server app/api/*.

// ---- Auth / User ----
export interface UserDTO {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
}

export interface TokenPair {
  token: string;
  refreshToken: string;
}

export interface RefreshResponse extends TokenPair {
  // /api/auth/refresh liefert token + refreshToken (Rotation)
}

// ---- QR-Login-Channel (§4.2) ----
export interface CreateChannelRequest {
  webPub: string; // Base64 32B
  deviceInfo?: string;
}

export interface CreateChannelResponse {
  channelId: string;
  channelSecret: string; // base64url, 43 Zeichen — NUR im Browser, NIE im QR
  expiresAt: string; // ISO8601
}

export type ChannelPollStatus = "pending" | "authorized" | "declined";

export interface PollPending {
  status: "pending";
  expiresAt: string;
}

export interface PollDeclined {
  status: "declined";
}

export interface PollAuthorized {
  status: "authorized";
  token: string;
  refreshToken: string;
  user: UserDTO;
  encryptedPayload: string; // Base64 nonce||ct||tag — opak
  phoneEphPub: string; // Base64 32B
}

export type PollResponse = PollPending | PollDeclined | PollAuthorized;

// ---- QR-Payload (§2.2) ----
export interface QrPayload {
  v: number;
  t: string;
  apiUrl: string;
  channelId: string;
  webPub: string;
  webDevice: string;
}

// ---- Key-Bundle (§keys) ----
export interface KeyBundleDTO {
  userId: string;
  identityKey: string;
  identitySigningKey: string;
  signedPreKey: string;
  signedPreKeyId: number;
  signedPreKeySig: string;
}

// ---- Conversations (§conversations/route) ----
export interface ParticipantDTO {
  id: string;
  name: string;
  avatarUrl: string | null;
  isOnline?: boolean;
  lastSeen?: string | null;
}

export interface ConversationDTO {
  id: string;
  type: string; // "DIRECT" | "GROUP"
  name: string | null;
  avatarUrl: string | null;
  lastMessageAt: string | null;
  lastMessagePreview: string | null;
  lastMessageSenderId?: string | null;
  unreadCount: number;
  participants: ParticipantDTO[];
  createdAt: string;
}

// ---- Messages (§conversations/[id]/messages) ----
export interface ReceiptDTO {
  userId: string;
  deliveredAt: string | null;
  readAt: string | null;
}

export interface MessageDTO {
  id: string;
  conversationId: string;
  senderId: string;
  type: string; // "TEXT" | ...
  content: string | null; // eigener per-Recipient-Ciphertext (Base64-Wire)
  contentType: string; // "e2e"
  senderIdentityKey: string | null; // Encryptor-Pubkey dieser Row (null bei Alt-Nachrichten)
  encMediaKey: string | null;
  createdAt: string;
  receipts?: ReceiptDTO[];
  media?: MediaItemDTO[]; // Multi-Image (MessageMedia-Rows)
  // Legacy-Einzelmedium (Bild/Video direkt auf der Message-Row) — der Normalfall aus
  // den Apps. `mediaUrl` = S3-Media-Id (Endpoint `/api/media/{id}`).
  mediaUrl?: string | null;
  mediaThumbnail?: string | null;
  mediaMimeType?: string | null;
  mediaWidth?: number | null;
  mediaHeight?: number | null;
}

export interface MediaItemDTO {
  id: string;
  imageId: string;
  width: number | null;
  height: number | null;
  size: number | null;
  mimeType: string | null;
  position: number;
}

export interface MessagesPage {
  data: MessageDTO[];
  pagination: { hasMore: boolean; nextCursor: string | null };
}

// ---- Senden (§5.8) ----
export interface RecipientPayload {
  userId: string;
  content: string; // Base64-Wire (Caption bzw. leer bei Medien)
  senderIdentityKey: string; // eigene identityPub Base64
  encMediaKey?: string; // Base64-Wire des mediaKey (nur Medien-Nachrichten)
}

export type MessageType = "TEXT" | "IMAGE" | "VIDEO";

export interface SendMessageRequest {
  type: MessageType;
  // "location" = Standort-Nachricht (specs/location-sharing.md §2): type TEXT, Body = E2E-
  // verschlüsseltes Koordinaten-JSON. Freie String-Spalte, der Server validiert sie nicht.
  contentType: "e2e" | "location";
  tempId: string;
  recipients: RecipientPayload[];
  // Einzelmedium (Bild/Video): Server legt es als mediaUrl-Row ab (Feldnamen exakt wie Route).
  mediaUrl?: string; // = imageId aus dem Upload
  mediaMimeType?: string; // echter MIME des entschlüsselten Blobs (z.B. image/jpeg, video/mp4)
  mediaWidth?: number;
  mediaHeight?: number;
  mediaDuration?: number; // Sekunden (nur Video)
}

// ---- Upload (/api/upload/image|video) ----
export interface MediaUploadResult {
  imageId: string;
  width: number;
  height: number;
  size: number;
  mimeType: string;
}

// ---- Kontakte (§contacts/route, lib/contacts.ts) ----
export interface ContactUserDTO {
  id: string;
  name: string;
  email: string;
  avatarUrl: string | null;
  statusText: string | null;
  isOnline?: boolean;
  lastSeen?: string | null;
}

export interface ContactEntryDTO {
  id: string;
  contactId: string;
  status: string; // "ACCEPTED" | ...
  nickname: string | null;
  isBlocked: boolean;
  isFavorite: boolean;
  user: ContactUserDTO;
}
