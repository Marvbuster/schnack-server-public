// Öffentliches i18n-Barrel — einziger Import-Pfad für Views (`../i18n`).
export { useI18n } from "./useI18n";
export { useLocaleStore } from "./localeStore";
export { translate, translatePlural } from "./translate";
export { default as LanguageSwitcher } from "./LanguageSwitcher";
export type { Locale, LocalePref, MessageKey, MessageParams } from "./types";
