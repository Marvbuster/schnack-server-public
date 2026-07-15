// localeStore (Zustand): navigator-Detect + In-App-Umschalter + localStorage-Persistenz.
// Bewusst localStorage (NICHT IndexedDB): Logout wipet IDB, die Sprachwahl soll überleben (i18n.md G6).
import { create } from "zustand";
import type { Locale, LocalePref } from "./types";

const SUPPORTED: readonly Locale[] = ["de", "en", "fr"];
const STORAGE_KEY = "schnack-web.locale";
/** Unbekannte System-Locale (z. B. es/it) → EN (i18n.md E1). */
const FALLBACK: Locale = "en";

/** Best-Match aus navigator.languages gegen die unterstützten Locales, sonst EN. */
function detectSystemLocale(): Locale {
  const langs =
    typeof navigator !== "undefined"
      ? navigator.languages ?? (navigator.language ? [navigator.language] : [])
      : [];
  for (const tag of langs) {
    const base = tag.toLowerCase().split("-")[0];
    if (base && (SUPPORTED as readonly string[]).includes(base)) return base as Locale;
  }
  return FALLBACK;
}

function readStoredPref(): LocalePref {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v === "de" || v === "en" || v === "fr" || v === "system") return v;
  } catch {
    /* localStorage nicht verfügbar (SSR/Privatmodus) → System */
  }
  return "system";
}

function persistPref(pref: LocalePref): void {
  try {
    localStorage.setItem(STORAGE_KEY, pref);
  } catch {
    /* ignore */
  }
}

/** Präferenz → konkrete Locale (System = navigator-Detect). */
function resolvePref(pref: LocalePref): Locale {
  return pref === "system" ? detectSystemLocale() : pref;
}

function applyDocumentLang(locale: Locale): void {
  if (typeof document !== "undefined") document.documentElement.lang = locale;
}

interface LocaleState {
  /** Roh-Präferenz (inkl. „system"). */
  pref: LocalePref;
  /** Aufgelöste, aktive Locale (nie „system"). */
  locale: Locale;
  /** Setzt die Präferenz, persistiert sie und aktualisiert <html lang>. Live, ohne Reload. */
  setLocale: (pref: LocalePref) => void;
}

const initialPref = readStoredPref();
const initialLocale = resolvePref(initialPref);
applyDocumentLang(initialLocale);

export const useLocaleStore = create<LocaleState>((set) => ({
  pref: initialPref,
  locale: initialLocale,
  setLocale: (pref) => {
    persistPref(pref);
    const locale = resolvePref(pref);
    applyDocumentLang(locale);
    set({ pref, locale });
  },
}));

// Test-/Tooling-Helfer (kein Teil des UI-Contracts).
export const __i18nInternals = { detectSystemLocale, resolvePref, STORAGE_KEY };
