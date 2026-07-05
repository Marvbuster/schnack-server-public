/**
 * Layer-2 E2E scenario engine — public barrel.
 *
 * Scenario authors import from here:
 *   import { ReferenceUser, freshRunId, describeE2E, SERVER_UP,
 *            createDirect, createGroup, sendText, shareImage, listConversations,
 *            inviteToGroup, acceptInvite, declineInvite, removeMember, changeRole, markRead,
 *            assertDecryptsTo, assertMediaSharedCorrectly, bootstrap } from './engine';
 *
 * See specs/e2e-crypto-suite.md (Layer 2). The reference crypto is KAT-verified
 * (runCryptoSelfTest reproduces V7 + V8 from specs/x3dh-vectors.json).
 */
export * from './server';
export * from './crypto';
export * from './user';
export * from './scenario';
