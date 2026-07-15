// i18n-Typen: Locale-Union + kompiletime-sichere Message-Keys (`namespace.key`).
import { de } from "./locales/de";

/** Unterstützte UI-Locales (i18n.md G1). */
export type Locale = "de" | "en" | "fr";

/** Nutzer-Präferenz: konkrete Locale oder „Systemsprache folgen". */
export type LocalePref = Locale | "system";

type Namespaces = typeof de;

/**
 * Alle gültigen Keys als Template-Literal-Union `${namespace}.${key}` — DE ist der SSOT,
 * aus dem die Key-Menge abgeleitet wird. Falscher Key ⇒ tsc-Fehler an der t()-Aufrufstelle.
 */
export type MessageKey = {
  [N in keyof Namespaces & string]: `${N}.${keyof Namespaces[N] & string}`;
}[keyof Namespaces & string];

/** Interpolations-Parameter (`{name}`-Syntax). */
export type MessageParams = Record<string, string | number>;
