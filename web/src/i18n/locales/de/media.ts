// media — Upload/Download/Galerie (Stub-Startmenge; Voll-Extraktion = Stage 2 / W3). DE = SSOT.
export const media = {
  download: "Herunterladen",
  // Sprach-neutrale Nachrichten-Platzhalter (Sentinel `{kind:'media'}`, erst zur Renderzeit
  // lokalisiert — nie fertig im Decrypt-Cache). Glyph-Präfixe cross-platform beibehalten.
  image: "🖼 Bild",
  video: "🎬 Video",
  file: "📎 Datei",
  voice: "🎤 Sprachnachricht",
  message: "🔒 Nachricht",
} as const;

export type MediaMessages = Record<keyof typeof media, string>;
