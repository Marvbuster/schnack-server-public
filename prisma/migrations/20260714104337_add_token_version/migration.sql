-- Token-Widerruf (Audit #14/#16): pro-User-Version, in jedes Access-JWT eingebettet.
-- Bump bei Passwort-/E-Mail-Change + Admin-Deaktivierung invalidiert bestehende Access-Tokens.
-- AlterTable
ALTER TABLE "User" ADD COLUMN "tokenVersion" INTEGER NOT NULL DEFAULT 0;
