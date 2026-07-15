// REST-Client: Base-URL, Bearer, X-API-Version, X-Locale, {data}-Unwrap, 401→Refresh+Retry.
import { API_URL, WEB_CLIENT_API_VERSION } from "../config";
import { useLocaleStore } from "../i18n/localeStore";

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

// Token-Provider + Refresh-Hook werden vom authStore registriert (kein Zirkularimport).
let tokenProvider: () => string | null = () => null;
let refreshHandler: (() => Promise<boolean>) | null = null;

export function setTokenProvider(fn: () => string | null): void {
  tokenProvider = fn;
}
export function setRefreshHandler(fn: (() => Promise<boolean>) | null): void {
  refreshHandler = fn;
}

export interface RequestOptions {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  auth?: boolean; // Bearer anhängen (Default: true)
  retryOnAuthFail?: boolean; // interner Rekursionsschutz
  unwrap?: boolean; // {data}-Envelope auspacken (Default: true; false = ganze Antwort, z.B. für Pagination)
}

function buildHeaders(opts: RequestOptions): Headers {
  const headers = new Headers(opts.headers ?? {});
  headers.set("X-API-Version", WEB_CLIENT_API_VERSION);
  // Aktive UI-Locale an den Server (i18n.md §3.1) — steuert negotiateLocale() für
  // lokalisierte Server-Fehlertexte (deprecated `error`-Fallback) und Push-Register-Locale.
  // Live aus dem Store gelesen (getState) → schlägt bei In-App-Sprachwechsel sofort durch.
  // Ein explizit gesetzter Header (opts.headers) gewinnt und wird nicht überschrieben.
  if (!headers.has("X-Locale")) {
    headers.set("X-Locale", useLocaleStore.getState().locale);
  }
  // FormData (Multipart-Upload) NICHT als JSON deklarieren — der Browser setzt den
  // Content-Type inkl. boundary selbst. Sonst nur echte Bodies als JSON markieren.
  const isForm = opts.body instanceof FormData;
  if (opts.body !== undefined && !isForm && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (opts.auth !== false) {
    const token = tokenProvider();
    if (token) headers.set("Authorization", `Bearer ${token}`);
  }
  return headers;
}

export async function apiFetch<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const url = path.startsWith("http") ? path : `${API_URL}${path}`;
  const headers = buildHeaders(opts);

  const body =
    opts.body === undefined
      ? undefined
      : opts.body instanceof FormData
        ? opts.body
        : JSON.stringify(opts.body);
  const res = await fetch(url, {
    method: opts.method ?? (opts.body !== undefined ? "POST" : "GET"),
    headers,
    body,
  });

  // 426: veralteter Client — Web-App muss neu geladen werden.
  if (res.status === 426) {
    throw new ApiError(426, "Bitte Web-App aktualisieren (neu laden)", "UPGRADE_REQUIRED");
  }

  // 401: genau EIN Refresh-Versuch, dann Retry.
  if (res.status === 401 && opts.auth !== false && opts.retryOnAuthFail !== false && refreshHandler) {
    const ok = await refreshHandler();
    if (ok) {
      return apiFetch<T>(path, { ...opts, retryOnAuthFail: false });
    }
  }

  let json: unknown = null;
  const text = await res.text();
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }

  if (!res.ok) {
    const errObj = (json ?? {}) as { error?: string; code?: string };
    throw new ApiError(res.status, errObj.error ?? `HTTP ${res.status}`, errObj.code);
  }

  // {data}-Envelope auspacken, falls vorhanden (außer unwrap === false).
  if (
    opts.unwrap !== false &&
    json &&
    typeof json === "object" &&
    "data" in (json as Record<string, unknown>)
  ) {
    return (json as { data: T }).data;
  }
  return json as T;
}
