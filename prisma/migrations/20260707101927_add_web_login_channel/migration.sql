-- CreateEnum
CREATE TYPE "WebLoginChannelStatus" AS ENUM ('PENDING', 'AUTHORIZED', 'DECLINED', 'CONSUMED');

-- CreateTable
CREATE TABLE "WebLoginChannel" (
    "id" TEXT NOT NULL,
    "secretHash" TEXT NOT NULL,
    "webPub" TEXT NOT NULL,
    "deviceInfo" TEXT,
    "status" "WebLoginChannelStatus" NOT NULL DEFAULT 'PENDING',
    "userId" TEXT,
    "encryptedPayload" TEXT,
    "phoneEphPub" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "authorizedAt" TIMESTAMP(3),
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WebLoginChannel_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WebLoginChannel_expiresAt_idx" ON "WebLoginChannel"("expiresAt");
