-- E-Mail-Normalisierung (Daten-Migration, keine Schema-Änderung).
--
-- Die Auth-Routen normalisieren E-Mails jetzt vor jedem Lookup (trim + lowercase,
-- lib/auth.ts normalizeEmail). Bestandszeilen mit Großbuchstaben würden dadurch
-- unerreichbar (Login-Input lowercase ≠ gespeicherte Mixed-Case-Row) → einmalig
-- angleichen.
--
-- Kollisions-sicher: User.email ist UNIQUE. Falls zwei Alt-Accounts sich nur in
-- der Schreibweise unterscheiden (Foo@x.de + foo@x.de), würde ein blindes UPDATE
-- den Deploy abbrechen. Solche Zeilen werden übersprungen (bleiben wie sie sind)
-- statt den Container-Start zu blockieren.
UPDATE "User" u
SET "email" = lower(u."email")
WHERE u."email" <> lower(u."email")
  AND NOT EXISTS (
    SELECT 1 FROM "User" o
    WHERE o."id" <> u."id" AND lower(o."email") = lower(u."email")
  );

-- Invite.email ist nicht unique → bedenkenlos normalisieren (Einlöse-Flow
-- normalisiert zusätzlich zur Laufzeit, deckt Alt-Invites doppelt ab).
UPDATE "Invite"
SET "email" = lower(trim("email"))
WHERE "email" <> lower(trim("email"));
