-- Nur im OSS-Repo (schnack-server-public), kommt aus scripts/public-overlay/.
--
-- Das private Repo hat seine Migrationen am 2026-07-14 zu 0_init zusammengefasst.
-- In 0_init stecken drei Änderungen vom 2026-07-12, für die es nie eine einzelne
-- Migration gab: die Tabelle "Call" (1:1-Anrufe) und die Push-Felder am User.
-- Das OSS-Repo behält seine Einzel-Historie, damit bestehende Installationen
-- weiter migrieren können, und bekommt diese Lücke hier nachgereicht.
-- IF NOT EXISTS, damit auch Datenbanken durchlaufen, die sie schon haben.

-- AlterTable
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "pushLocale" TEXT,
ADD COLUMN IF NOT EXISTS "voipPushToken" TEXT;

-- CreateTable
CREATE TABLE IF NOT EXISTS "Call" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "callerId" TEXT NOT NULL,
    "calleeId" TEXT NOT NULL,
    "media" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answeredAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "endedBy" TEXT,

    CONSTRAINT "Call_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Call_callerId_startedAt_idx" ON "Call"("callerId", "startedAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Call_calleeId_startedAt_idx" ON "Call"("calleeId", "startedAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Call_conversationId_startedAt_idx" ON "Call"("conversationId", "startedAt");
