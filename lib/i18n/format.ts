// Minimaler {name}-Interpolations-Helper (specs/i18n.md G4/§4.1).
//
// Bewusst KEINE ICU-Runtime: der Server hat nur eine Handvoll Strings mit Args
// und (v1) keine Plural-Fälle. Argument-Namen sind kanonisch (`{max}`, `{count}`,
// `{groupName}`, `{inviterName}` …) und über de/en/fr identisch
// (specs/api-error-codes.md §2 Punkt 7, specs/i18n-keys.md §4).

export type FormatArgs = Record<string, string | number>;

/**
 * Ersetzt `{name}`-Platzhalter im Template durch die passenden Args.
 * Unbekannte Platzhalter bleiben unverändert stehen (fail-safe, kein Throw).
 */
export function format(template: string, args?: FormatArgs): string {
  if (!args) return template;
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(args, key) ? String(args[key]) : match,
  );
}
