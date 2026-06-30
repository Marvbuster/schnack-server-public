# Security Policy

## Sicherheitslücken melden

Bitte Sicherheitslücken **nicht** über öffentliche Issues melden, sondern
vertraulich:

- per E-Mail an `kontakt@robware.de` *(vor Veröffentlichung eintragen)*, oder
- über die „Privately report a vulnerability"-Funktion der GitHub Security Advisories.

Bitte gib eine Beschreibung, betroffene Version/Commit und (wenn möglich) eine
Reproduktion an. Wir bestätigen den Eingang in der Regel innerhalb weniger Tage.

## E2E-Eigenschaft

Schnack ist ein Ende-zu-Ende-verschlüsselter Messenger: Der Server ist **blind**
für Nachrichteninhalte (Ver-/Entschlüsselung passiert auf den Geräten). Berichte,
die diese Eigenschaft verletzen (Server sieht Klartext), behandeln wir mit
höchster Priorität.

## Hinweis für Betreiber

Wer eine eigene Instanz betreibt, ist selbst für deren Absicherung und für die
Einhaltung anwendbarer Vorschriften (z. B. DSGVO) verantwortlich. Eine
Härtungs-Checkliste steht in [`deploy/README.md`](deploy/README.md).
