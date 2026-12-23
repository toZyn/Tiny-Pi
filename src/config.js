import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_BASE_URL = "https://api.freepi.ai";
// Última versión publicada observada en /client-version y package.json del CLI.
export const DEFAULT_CLIENT_VERSION = "0.6.45";
// Versión actual del texto de consentimiento del CLI.
export const DEFAULT_CONSENT_VERSION = "4";

export function freePiDir(env = process.env) {
  return env.FREEPI_DIR || join(homedir(), ".free-pi");
}

/** Misma ruta y formato que usa free-pi-cli, para reutilizar su login. */
export function defaultCredentialsPath(env = process.env) {
  return env.FREEPI_CREDENTIALS_PATH || join(freePiDir(env), "agent", "credentials.json");
}

/** Historial propio del módulo (no interfiere con las sesiones del CLI). */
export function defaultHistoryDir(env = process.env) {
  return env.FREEPI_HISTORY_DIR || join(homedir(), ".free-pi-direct", "history");
}

export function resolveBaseUrl(env = process.env) {
  return (env.FREEPI_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, "");
}

export function deviceReport() {
  try {
    const { timeZone, locale } = Intl.DateTimeFormat().resolvedOptions();
    return {
      ...(timeZone ? { timezone: timeZone } : {}),
      ...(locale ? { locale } : {}),
    };
  } catch {
    return {};
  }
}

export function normalizeOrigin(url) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : undefined;
  } catch {
    return undefined;
  }
}
