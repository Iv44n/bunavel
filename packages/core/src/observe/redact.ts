/*
 * Shared by health checks and the logger. Error messages from drivers can carry connection
 * strings, tokens and passwords. Every pattern here has bounded repetitions and no nested
 * quantifiers, and values are scanned by plain loops, so redaction stays linear: a hostile
 * message can't stall the event loop (liveness included). Callers cap the input too.
 */

const MAX_VALUE = 500;

/**
 * A cheap first pass: every pattern below needs one of these (`://`, `@`, `=`, `:`, an auth
 * scheme or a JWT's `eyJ`), so a message without any skips the full scan.
 */
const MAYBE_SECRET =
  /[:=@]|eyJ|bearer|basic|token|apikey|digest|negotiate|ntlm|sk_|rk_|sk-ant-|sk-proj-|glpat-|npm_|gh[opusr]_|github_pat_|AKIA|ASIA|xox[bpas]-|AIza|-----BEGIN/i;

/**
 * Values shaped like well-known credentials, wherever they appear: Stripe, Anthropic and
 * OpenAI keys, GitHub and GitLab tokens, npm tokens, AWS access key ids, Slack tokens, Google
 * API keys. Lengths have no upper bound (a long key isn't left whole for being long).
 */
const CREDENTIAL_VALUE_RE =
  /\b(?:[sr]k_(?:live|test)_\w{8,}|sk-(?:ant|proj)-[\w-]{16,}|glpat-[\w-]{20,}|npm_[A-Za-z0-9]{30,}|gh[opusr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|(?:AKIA|ASIA)[A-Z0-9]{16}\b|xox[bpas]-[\w-]{10,}|AIza[\w-]{35,})/g;
/** A PEM or PGP private key block, to its END line, or to the end of the text without one. */
const PEM_RE =
  /-----BEGIN (?:[A-Z ]{0,40}PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----[\s\S]*?(?:-----END (?:[A-Z ]{0,40}PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----|$)/g;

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
const SECRET_ENDINGS = ['password', 'passwd', 'secret', 'passphrase', 'passcode'];
/** Whole keys that are secrets though they run words together. */
const SECRET_KEYS = new Set([
  'apikey',
  'accesskey',
  'secretkey',
  'privatekey',
  'apitoken',
  'authtoken',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'sessiontoken',
  'sessionkey',
  'signingkey',
  'encryptionkey',
  'masterkey',
  'accountkey',
  // Azure SAS: the signature in a query string, and the whole SharedAccessSignature=.
  'sig',
  'sharedaccesssignature',
]);
/**
 * Keys that end like a secret but name data: an error, a lookup or database key, an id
 * (compared without case, `_`, `-` or `.`). Anything else ending in `key` is a credential
 * (`appKey`, `AccountKey`, `consumer_key`, `service_role_key`, `x-functions-key`).
 */
const NOT_SECRET = new Set([
  'nosuchkey',
  'keyid',
  'cachekey',
  'sortkey',
  'partitionkey',
  'primarykey',
  'foreignkey',
  'idempotencykey',
  'routingkey',
  'publickey',
  'hashkey',
  'rangekey',
  'objectkey',
  'uniquekey',
  'compositekey',
  'lookupkey',
  'groupkey',
  'messagekey',
  'dedupkey',
  'deduplicationkey',
  'i18nkey',
  'translationkey',
]);

/**
 * @internal `client_secret`, `x-api-key`, `AWSAccessKeyId`, `dbpassword`, `key`, `appKey`:
 * yes. `monkey`, `author`, `keys`, `cacheKey`, `sortKey`, `keyId`: no.
 */
export function isSecretKey(key: string): boolean {
  const lower = key.toLowerCase();

  if (NOT_SECRET.has(lower.replace(/[_.-]/g, ''))) return false;

  if (SECRET_KEYS.has(lower)) return true;

  if (SECRET_ENDINGS.some((word) => lower.endsWith(word))) return true;

  // `session_id`, `session-id`, `session.id`: a session id with a separator before `id`.
  if (/session[_.-]+id$/.test(lower)) return true;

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

/** A URL's userinfo (`postgres://admin:hunter2@`): the scheme is kept. */
const URL_USERINFO_RE = /\b([a-z][a-z0-9+.-]{0,30}:\/\/)[^\s/?#@'"<>]{1,256}@/gi;

/**
 * @internal Strips credentials and secret pairs from a message. The input is cut to
 * `maxInput` characters first and the result to `maxOutput` (with an ellipsis). `urls`:
 * `'whole'` replaces any URL (health checks, whose errors name internal hosts), `'credentials'`
 * only a URL's userinfo, its secret query values going with the other secret pairs (logs).
 * Health checks use 2000 and 300; the logger cuts strings itself before calling this.
 */
export function redactText(
  message: string,
  maxInput = Infinity,
  maxOutput = Infinity,
  urls: 'whole' | 'credentials' = 'whole',
): string {
  const input = message.length > maxInput ? message.slice(0, maxInput) : message;

  if (!MAYBE_SECRET.test(input)) {
    return input.length > maxOutput ? `${input.slice(0, maxOutput)}…` : input;
  }

  const cleaned = input
    .replace(
      urls === 'whole' ? URL_RE : URL_USERINFO_RE,
      urls === 'whole' ? '[redacted url]' : '$1[redacted]@',
    )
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
    .replace(JWT_RE, '[redacted]')
    .replace(PEM_RE, '[redacted private key]')
    .replace(CREDENTIAL_VALUE_RE, '[redacted]');
  const paired = redactPairs(cleaned);

  return paired.length > maxOutput ? `${paired.slice(0, maxOutput)}…` : paired;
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
