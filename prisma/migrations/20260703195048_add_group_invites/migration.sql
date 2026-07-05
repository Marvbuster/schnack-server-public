-- CreateEnum
CREATE TYPE "GroupInviteStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DECLINED');

-- CreateEnum
CREATE TYPE "HistoryShare" AS ENUM ('NONE', 'LAST_100', 'ALL');

-- CreateTable
CREATE TABLE "GroupInvite" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "invitedUserId" TEXT NOT NULL,
    "invitedBy" TEXT NOT NULL,
    "historyShare" "HistoryShare" NOT NULL DEFAULT 'NONE',
    "status" "GroupInviteStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "respondedAt" TIMESTAMP(3),
    "historySharedAt" TIMESTAMP(3),

    CONSTRAINT "GroupInvite_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "GroupInvite_invitedUserId_status_idx" ON "GroupInvite"("invitedUserId", "status");

-- CreateIndex
CREATE INDEX "GroupInvite_invitedBy_status_idx" ON "GroupInvite"("invitedBy", "status");

-- CreateIndex
CREATE UNIQUE INDEX "GroupInvite_conversationId_invitedUserId_key" ON "GroupInvite"("conversationId", "invitedUserId");

-- AddForeignKey
ALTER TABLE "GroupInvite" ADD CONSTRAINT "GroupInvite_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
