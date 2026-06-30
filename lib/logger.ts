const COLORS = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
} as const;

type LogLevel = 'AUTH' | 'SOCKET' | 'CRYPTO' | 'PUSH' | 'MSG' | 'ERROR';

const LEVEL_COLORS: Record<LogLevel, string> = {
  AUTH: COLORS.green,
  SOCKET: COLORS.cyan,
  CRYPTO: COLORS.magenta,
  PUSH: COLORS.yellow,
  MSG: COLORS.blue,
  ERROR: COLORS.red,
};

// User-ID → Name Cache (für lesbare Logs)
const userNames: Map<string, string> = new Map();

export function setUserName(userId: string, name: string) {
  userNames.set(userId, name);
}

function userName(userId: string): string {
  const name = userNames.get(userId);
  // Ein registrierter (auch leerer) Name gilt als gecached; nur ein fehlender
  // Eintrag (undefined) fällt auf die gekürzte ID zurück.
  return name !== undefined ? `${name} (${userId.slice(0, 8)})` : userId.slice(0, 8);
}

export function log(level: LogLevel, message: string, meta?: Record<string, unknown>) {
  const ts = new Date().toISOString().slice(11, 23);
  const color = LEVEL_COLORS[level];
  const prefix = `${COLORS.dim}${ts}${COLORS.reset} ${color}[${level}]${COLORS.reset}`;

  if (meta && Object.keys(meta).length > 0) {
    const metaStr = Object.entries(meta)
      .map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`)
      .join(' ');
    console.log(`${prefix} ${message} ${COLORS.dim}${metaStr}${COLORS.reset}`);
  } else {
    console.log(`${prefix} ${message}`);
  }
}

// Convenience
export const logger = {
  auth: (msg: string, meta?: Record<string, unknown>) => log('AUTH', msg, meta),
  socket: (msg: string, meta?: Record<string, unknown>) => log('SOCKET', msg, meta),
  crypto: (msg: string, meta?: Record<string, unknown>) => log('CRYPTO', msg, meta),
  push: (msg: string, meta?: Record<string, unknown>) => log('PUSH', msg, meta),
  msg: (msg: string, meta?: Record<string, unknown>) => log('MSG', msg, meta),
  error: (msg: string, meta?: Record<string, unknown>) => log('ERROR', msg, meta),
  userName,
  setUserName,
};
