-- AlterEnum: GroupRole in korrekter Reihenfolge NEU erstellen (ADMIN < MODERATOR < MEMBER),
-- damit `orderBy: { role: 'asc' }` ADMIN→MODERATOR→MEMBER liefert.
-- (Ein einfaches `ADD VALUE 'MODERATOR'` würde den Wert ans Enum-Ende hängen → falsche Sortierung.)
-- Bestandsdaten (ADMIN/MEMBER) bleiben gültig; kein Backfill nötig.
ALTER TYPE "GroupRole" RENAME TO "GroupRole_old";
CREATE TYPE "GroupRole" AS ENUM ('ADMIN', 'MODERATOR', 'MEMBER');
ALTER TABLE "ConversationParticipant" ALTER COLUMN "role" DROP DEFAULT;
ALTER TABLE "ConversationParticipant" ALTER COLUMN "role" TYPE "GroupRole" USING ("role"::text::"GroupRole");
ALTER TABLE "ConversationParticipant" ALTER COLUMN "role" SET DEFAULT 'MEMBER';
DROP TYPE "GroupRole_old";
