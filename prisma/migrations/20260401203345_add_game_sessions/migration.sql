-- CreateEnum
CREATE TYPE "GameSessionStatus" AS ENUM ('ACTIVE', 'FINISHED');

-- CreateTable
CREATE TABLE "GameSession" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "inviteMessageId" TEXT NOT NULL,
    "board" TEXT NOT NULL,
    "currentPlayer" TEXT NOT NULL DEFAULT 'B',
    "playerBlack" TEXT NOT NULL,
    "playerWhite" TEXT NOT NULL,
    "status" "GameSessionStatus" NOT NULL DEFAULT 'ACTIVE',
    "scoreBlack" INTEGER NOT NULL DEFAULT 2,
    "scoreWhite" INTEGER NOT NULL DEFAULT 2,
    "winner" TEXT,
    "moveCount" INTEGER NOT NULL DEFAULT 0,
    "lastMoveRow" INTEGER,
    "lastMoveCol" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GameSession_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "GameSession_inviteMessageId_key" ON "GameSession"("inviteMessageId");

-- CreateIndex
CREATE INDEX "GameSession_conversationId_status_idx" ON "GameSession"("conversationId", "status");

-- AddForeignKey
ALTER TABLE "GameSession" ADD CONSTRAINT "GameSession_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GameSession" ADD CONSTRAINT "GameSession_playerBlack_fkey" FOREIGN KEY ("playerBlack") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GameSession" ADD CONSTRAINT "GameSession_playerWhite_fkey" FOREIGN KEY ("playerWhite") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
