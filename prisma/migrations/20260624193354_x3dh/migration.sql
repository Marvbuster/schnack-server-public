-- AlterTable
ALTER TABLE "MessageRecipient" ADD COLUMN     "x3dhHeader" TEXT;

-- AlterTable
ALTER TABLE "PreKeyBundle" ADD COLUMN     "identitySigningKey" TEXT NOT NULL DEFAULT '';

-- CreateIndex
CREATE UNIQUE INDEX "OneTimePreKey_userId_keyId_key" ON "OneTimePreKey"("userId", "keyId");
