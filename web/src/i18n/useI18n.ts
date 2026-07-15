// useI18n(): React-Hook, der t()/plural() an die aktive Locale bindet und bei Sprachwechsel
// re-rendert (Zustand-Subscription). Zentraler Zugriffspunkt für alle Views.
import { useLocaleStore } from "./localeStore";
import { translate, translatePlural } from "./translate";
import type { MessageKey, MessageParams } from "./types";

export function useI18n() {
  const locale = useLocaleStore((s) => s.locale);
  const pref = useLocaleStore((s) => s.pref);
  const setLocale = useLocaleStore((s) => s.setLocale);

  const t = (key: MessageKey, params?: MessageParams): string => translate(locale, key, params);
  const plural = (baseKey: string, count: number, params?: MessageParams): string =>
    translatePlural(locale, baseKey, count, params);

  return { locale, pref, setLocale, t, plural };
}
