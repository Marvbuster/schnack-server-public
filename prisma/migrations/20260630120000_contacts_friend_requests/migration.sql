-- Friend-Request-Flow: Contact bekommt einen `status` (PENDING|ACCEPTED).
-- Altkontakte sind alle ACCEPTED (DEFAULT), und einseitige Altkontakte werden
-- rückwirkend beidseitig gespiegelt (niemand verliert Kontakte, die Gegenseite
-- bekommt den Kontakt automatisch als ACCEPTED).

-- CreateEnum
CREATE TYPE "ContactStatus" AS ENUM ('PENDING', 'ACCEPTED');

-- AlterTable: bestehende Zeilen werden über DEFAULT automatisch ACCEPTED.
ALTER TABLE "Contact" ADD COLUMN "status" "ContactStatus" NOT NULL DEFAULT 'ACCEPTED';

-- CreateIndex: schnelle Incoming-Pending-Abfrage (contactId = me, status = PENDING).
CREATE INDEX "Contact_contactId_status_idx" ON "Contact"("contactId", "status");

-- Data-Migration (Mirror-Backfill): für jede einseitige Altkontakt-Zeile, die noch
-- keine Gegenzeile hat, eine ACCEPTED-Spiegelzeile in der Gegenrichtung anlegen.
-- Dadurch wird der bisher einseitige Insert nachträglich bidirektional.
INSERT INTO "Contact" (id, "userId", "contactId", status, "isBlocked", "isFavorite", "createdAt")
SELECT gen_random_uuid(), c."contactId", c."userId", 'ACCEPTED', false, false, now()
FROM "Contact" c
WHERE NOT EXISTS (
  SELECT 1 FROM "Contact" m
  WHERE m."userId" = c."contactId" AND m."contactId" = c."userId"
);
