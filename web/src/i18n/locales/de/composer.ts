// composer — Nachrichten-Eingabe (Composer.tsx). DE = SSOT.
export const composer = {
  placeholder: "Nachricht",
  attach_a11y: "Bild oder Video anhängen",
} as const;

export type ComposerMessages = Record<keyof typeof composer, string>;
