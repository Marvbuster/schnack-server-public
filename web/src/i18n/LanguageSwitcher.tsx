// Sprachumschalter-Gerüst (i18n.md G6): System / Deutsch / English / Français.
// Sprachnamen sind Autonyme (nie übersetzt); nur „System" + a11y-Label sind lokalisiert.
// Erscheint auf der Login-Card und im Shell-Footer. Live-Umschaltung ohne Reload.
import { useI18n } from "./useI18n";
import type { LocalePref } from "./types";

interface Props {
  className?: string;
}

export default function LanguageSwitcher({ className }: Props) {
  const { pref, setLocale, t } = useI18n();

  return (
    <select
      className={className ?? "lang-switcher"}
      aria-label={t("shell.language_switcher_a11y")}
      value={pref}
      onChange={(e) => setLocale(e.target.value as LocalePref)}
    >
      <option value="system">{t("shell.language_system")}</option>
      <option value="de">Deutsch</option>
      <option value="en">English</option>
      <option value="fr">Français</option>
    </select>
  );
}
