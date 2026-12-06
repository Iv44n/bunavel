/*
 * Error messages from drivers can carry connection strings, tokens and passwords. Every
 * pattern here has bounded repetitions and no nested quantifiers, values are scanned by
 * plain loops, and the input is cut to MAX_INPUT first, so redaction stays linear: a hostile
 * message can't stall the event loop (liveness included).
 */

const MAX_INPUT = 2000;
const MAX_MESSAGE = 300;
const MAX_VALUE = 500;

/** Anything URL-shaped (connection strings, presigned URLs, webhooks with tokens). */
const URL_RE = /\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s'"<>]{1,1000}/gi;
/** `user:password@host` without a scheme, where the host has a dot or a port (or is localhost). */
const USERINFO_RE =
  /(?<![^\s'"(<=,])[^\s:@/'"(<]{1,64}:[^\s@/'"]{1,128}@(?=localhost\b|[\w-]{1,63}(?:\.[\w-]{1,63}){1,10}|[\w.-]{1,253}:\d)/g;
/**
 * `user:password@host` with a single-label host (`postgres:hunter2@db`). Redacted only when
 * the password looks like a credential or the user is a well-known account, so
 * `job 12:retry@worker-3` is left alone.
 */
const SHORT_USERINFO_RE = /(?<![^\s'"(<=,])([^\s:@/'"(<]{1,64}):([^\s@/'"]{1,128})@(?=[\w-])/g;
const KNOWN_USERS = new Set([
  'admin',
  'default',
  'guest',
  'minioadmin',
  'mysql',
  'postgres',
  'redis',
  'root',
  'sa',
  'user',
]);
/** An authorization scheme and its credentials (`Basic dXNlcjpwYXNz`, `Bearer x`, `Token x`). */
const AUTH_SCHEME_RE = /\b(Bearer|Basic|Token|ApiKey|Negotiate|NTLM)\s{1,5}([^\s,;'"]{1,2000})/gi;
/** `Digest username="...", response="..."`: everything after the scheme, to the line end. */
const DIGEST_RE = /\bDigest\s{1,5}(?=[A-Za-z]{1,32}=)[^\r\n]{1,2000}/g;
/** A bare JWT (`eyJ...`). */
const JWT_RE = /\beyJ[\w-]{1,2000}(?:\.[\w-]{1,2000}){1,2}/g;
/**
 * The key and separator of a `key=value`, `key: value` or `"key": "value"` pair. Whether
 * the key names a secret is decided by isSecretKey() on the whole key, so `monkey=3` or
 * `keys: 4000` survive; the value's extent is found by valueEnd().
 */
const KEY_RE = /(?<![\w.-])(["']?)([A-Za-z][\w.-]{0,63})\1(\s{0,5}[=:]\s{0,5})/g;
/** Where an unquoted secret value stops: before the next pair (`password=x user=bob`). */
const NEXT_PAIR_RE = /\s[A-Za-z][\w.-]{0,63}["']?\s{0,5}[=:]/;

/** Secret words a key can end with, after a separator or a camelCase hump (or alone). */
const SECRET_SUFFIXES = [
  'keyid',
  'key',
  'pass',
  'pwd',
  'token',
  'authorization',
  'auth',
  'sessionid',
  'session',
  'cookie',
  'signature',
  'credentials',
  'credential',
];
/** Secret words a key can end with in any way (`dbpassword`, `clientsecret`). */
const SECRET_ENDINGS = ['password', 'passwd', 'secret'];
/** Whole keys that are secrets though they run words together. */
const SECRET_KEYS = new Set(['apikey', 'accesskey', 'secretkey', 'privatekey', 'apitoken']);
/** Keys that end like a secret but name an error or a count. */
const NOT_SECRET = new Set(['nosuchkey']);

/** @internal `client_secret`, `x-api-key`, `AWSAccessKeyId`, `dbpassword`: yes. `monkey`, `author`, `keys`: no. */
export function isSecretKey(key: string): boolean {
  const lower = key.toLowerCase();
  if (NOT_SECRET.has(lower)) return false;
  if (SECRET_KEYS.has(lower)) return true;
  if (SECRET_ENDINGS.some((word) => lower.endsWith(word))) return true;
  for (const word of SECRET_SUFFIXES) {
    if (!lower.endsWith(word)) continue;
    const start = key.length - word.length;
    if (start === 0) return true;
    const before = key[start - 1]!;
    // A separator, or a camelCase hump (`accessToken`, `AWSAccessKeyId`).
    if (before === '_' || before === '-' || before === '.') return true;
    const first = key[start]!;
    if (first >= 'A' && first <= 'Z') return true;
  }
  return false;
}

/** Keys whose whole value is a credential, spaces and `;`-separated pairs included. */
function isWholeValueKey(key: string): boolean {
  const lower = key.toLowerCase();
  return lower.endsWith('authorization') || lower.endsWith('cookie');
}

/**
 * Credential-shaped: long enough, and not a plain word (`hunter2`, `dXNlcjpwYXNz`, `a.b-c`
 * yes; `retry`, `authentication`, `4` no).
 */
function looksLikeCredential(value: string, minLength: number): boolean {
  if (value.length < minLength) return false;
  const letter = /[A-Za-z]/.test(value);
  if (letter && /\d/.test(value)) return true;
  if (/[a-z]/.test(value) && /[A-Z]/.test(value)) return true;
  return /[^\w]/.test(value);
}

/** @internal Strips URLs, credentials and secret pairs from a message, and caps its length. */
export function redact(message: string): string {
  const cleaned = message
    .slice(0, MAX_INPUT)
    .replace(URL_RE, '[redacted url]')
    .replace(USERINFO_RE, '[redacted]@')
    .replace(SHORT_USERINFO_RE, (match, user: string, password: string) =>
      KNOWN_USERS.has(user.toLowerCase()) || looksLikeCredential(password, 6)
        ? '[redacted]@'
        : match,
    )
    .replace(DIGEST_RE, 'Digest [redacted]')
    .replace(AUTH_SCHEME_RE, (match, scheme: string, value: string) =>
      scheme.toLowerCase() === 'bearer' || looksLikeCredential(value, 8)
        ? `${scheme} [redacted]`
        : match,
    )
    .replace(JWT_RE, '[redacted]');
  const paired = redactPairs(cleaned);
  return paired.length > MAX_MESSAGE ? `${paired.slice(0, MAX_MESSAGE)}…` : paired;
}

/**
 * Redacts the value of every secret pair. A pair whose key isn't a secret is skipped past
 * its key only, so a secret pair inside its value (`failed: password=x`) is still found.
 */
function redactPairs(text: string): string {
  KEY_RE.lastIndex = 0;
  let out = '';
  let last = 0;
  for (let m = KEY_RE.exec(text); m !== null; m = KEY_RE.exec(text)) {
    const [match, , key = ''] = m;
    const start = m.index + match.length;
    if (!isSecretKey(key)) continue;
    const end = valueEnd(text, start, isWholeValueKey(key));
    if (end === start) continue;
    out += `${text.slice(last, start)}[redacted]`;
    last = end;
    KEY_RE.lastIndex = end;
  }
  return out + text.slice(last);
}

/**
 * Where the value starting at `start` ends. A quoted value ends at its closing quote (JSON
 * escapes skipped). An unquoted one ends at the line end, and, unless `whole`, at `,` `;`
 * `&` `}` or a quote, and before the next `key=` pair, so `password = my secret phrase` is
 * redacted whole.
 */
function valueEnd(text: string, start: number, whole: boolean): number {
  const quote = text[start];
  if (quote === '"' || quote === "'") {
    const limit = Math.min(text.length, start + MAX_VALUE);
    for (let i = start + 1; i < limit; i++) {
      if (text[i] === '\\') i++;
      else if (text[i] === quote) return i + 1;
    }
    return limit;
  }
  const limit = whole ? text.length : Math.min(text.length, start + MAX_VALUE);
  let end = start;
  for (; end < limit; end++) {
    const c = text[end];
    if (c === '\n' || c === '\r') break;
    if (!whole && (c === ',' || c === ';' || c === '&' || c === '}' || c === '"' || c === "'"))
      break;
  }
  if (!whole) {
    const next = NEXT_PAIR_RE.exec(text.slice(start, end));
    if (next) end = start + next.index;
  }
  while (end > start && (text[end - 1] === ' ' || text[end - 1] === '\t')) end--;
  return end;
}

/** @internal `{ message, code? }` for a failed check, with secrets stripped. */
export function describe(error: unknown): { message: string; code?: string } {
  if (!(error instanceof Error)) return { message: redact(String(error)) };
  const code = (error as { code?: unknown }).code;
  const message = redact(error.message || error.name || 'check failed');
  return typeof code === 'string' && code !== '' ? { message, code: redact(code) } : { message };
}

/** @internal A failed part's reason: its error code if it has one, else its message. */
export function reason(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return redact(typeof code === 'string' ? code : error.message);
  }
  return redact(String(error));
}
