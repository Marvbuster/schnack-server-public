// Message-Barrel: alle Locales unter einem Objekt (Runtime-Lookup in translate.ts).
import { de } from "./de";
import { en } from "./en";
import { fr } from "./fr";

export const messages = { de, en, fr } as const;
export { de };
