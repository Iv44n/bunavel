import {
  BUILT_IN_HOSTS,
  DEFAULT_CONTENT_LENGTH,
  GEN_AI_READERS,
  MIN_CONTENT_LENGTH,
  PATH_ENDPOINTS,
} from '../gen-ai/gen-ai.constants';
import type { GenAiApiReader } from '../interfaces/gen-ai-api-reader.interface';
import type { GenAiEndpoint, GenAiOptions } from '../interfaces/gen-ai-options.interface';
import type {
  ResolvedGenAi,
  ResolvedGenAiEndpoint,
} from '../interfaces/resolved-telemetry-options.interface';

const fail = (message: string): never => {
  throw new Error(`TelemetryModule: ${message}`);
};

/**
 * A copy of a user's RegExp that keeps no position between tests (a frozen one, whose
 * lastIndex can't be reset, works too): `g` dropped, and a sticky (`y`) pattern, which only
 * matches at the start, anchored with `^` instead.
 */
function statelessRegExp(re: RegExp): RegExp {
  const flags = re.flags.replace(/[gy]/g, '');

  return new RegExp(re.sticky ? `^(?:${re.source})` : re.source, flags);
}

/** `api.x.ai` exactly, `*.example.com` as a suffix (the bare domain too), a RegExp as is. */
function hostMatcher(host: string | RegExp): (hostname: string) => boolean {
  if (host instanceof RegExp) {
    const re = statelessRegExp(host);

    return (hostname) => re.test(hostname);
  }

  const lower = host.toLowerCase();

  if (lower.startsWith('*.')) {
    const bare = lower.slice(2);
    const suffix = lower.slice(1);

    return (hostname) => hostname === bare || hostname.endsWith(suffix);
  }

  return (hostname) => hostname === lower;
}

/** A plain object (not an array, a Date, a class instance) with only `keys`. */
function plainObject(
  value: unknown,
  where: string,
  keys: readonly string[],
): Record<string, unknown> {
  const proto =
    typeof value === 'object' && value !== null ? Object.getPrototypeOf(value) : undefined;

  if (proto !== Object.prototype && proto !== null) return fail(`${where} must be a plain object`);

  for (const key of Object.keys(value as object))
    if (!keys.includes(key))
      fail(`${where} has an unknown option '${key}' (known: ${keys.join(', ')})`);

  return value as Record<string, unknown>;
}

/**
 * What is wrong with a host (undefined: nothing): `llm.internal`, `*.example.com` and
 * `[::1]` are fine; a port, a path, userinfo, whitespace, a trailing dot, a bare `*` or
 * non-ASCII letters (use the punycode form, as URL.hostname has it) are not.
 */
function hostProblem(host: string): string | undefined {
  if (host === '') return 'must not be empty';

  for (let i = 0; i < host.length; i++) {
    const c = host.charCodeAt(i);

    if (c > 126) return 'must be ASCII: use the punycode form (xn--...)';

    if (c <= 32) return 'must not contain whitespace';
  }

  if (host.includes('/') || host.includes('@'))
    return 'must be a hostname, without a path or userinfo';

  if (host.startsWith('[')) {
    const ok = host.length > 2 && host.endsWith(']') && host.indexOf(']') === host.length - 1;

    return ok
      ? canonicalProblem(host)
      : 'must be a bracketed IPv6 address without a port, such as [::1]';
  }

  if (host.includes(':'))
    return host.split(':').length > 2
      ? `must bracket an IPv6 address: '[${host}]'`
      : 'must be a hostname without a port';

  const name = host.startsWith('*.') ? host.slice(2) : host;

  if (name === '' || name.includes('*')) return "takes '*' only as a '*.' prefix";

  if (host.endsWith('.')) return 'must not end with a dot';

  if (name.startsWith('.') || name.includes('..'))
    return "must not have empty labels (use '*.example.com' for a domain and its subdomains)";

  return canonicalProblem(name);
}

/**
 * A hostname must be written as URL.hostname has it, or it would never match: `127.1`,
 * `.example.com`, `a%20b`, a long-form IPv6 address are refused with the form to use.
 */
function canonicalProblem(name: string): string | undefined {
  let canonical: string;

  try {
    canonical = new URL(`http://${name}`).hostname;
  } catch {
    return 'is not a valid hostname';
  }

  return canonical === name.toLowerCase()
    ? undefined
    : `must be written as URL.hostname has it: '${canonical}'`;
}

function compile(e: unknown, where: string, byPath = false): ResolvedGenAiEndpoint {
  plainObject(e, where, ['host', 'path', 'match', 'provider', 'api']);

  const { host, path, match, provider, api } = e as Partial<GenAiEndpoint>;
  const reader =
    typeof api === 'string' && Object.hasOwn(GEN_AI_READERS, api) ? GEN_AI_READERS[api] : undefined;

  if (!reader) fail(`${where}.api must be one of ${Object.keys(GEN_AI_READERS).join(', ')}`);

  if (typeof provider !== 'string' || provider === '')
    fail(`${where}.provider must be a non-empty string`);

  if (host !== undefined && !(host instanceof RegExp) && typeof host !== 'string')
    fail(`${where}.host must be a hostname, a *.suffix or a RegExp`);

  const problem = typeof host === 'string' ? hostProblem(host) : undefined;

  if (problem) fail(`${where}.host ${problem}`);

  if (path !== undefined && !(path instanceof RegExp) && (typeof path !== 'string' || path === ''))
    fail(`${where}.path must be a non-empty string or a RegExp`);

  if (match !== undefined && typeof match !== 'function') fail(`${where}.match must be a function`);

  return {
    host: host === undefined ? undefined : hostMatcher(host),
    path: path instanceof RegExp ? statelessRegExp(path) : (path ?? reader!.path),
    match,
    provider: provider!,
    reader: reader!,
    byPath,
  };
}

/** Each known host once per API: the provider by host, the API by path. */
function builtInEndpoints(): ResolvedGenAiEndpoint[] {
  const readers: GenAiApiReader[] = Object.values(GEN_AI_READERS);

  return BUILT_IN_HOSTS.flatMap(([host, provider]) =>
    readers.map((reader) => ({
      host: hostMatcher(host),
      path: reader.path,
      match: undefined,
      provider,
      reader,
      byPath: false,
    })),
  );
}

/**
 * The capture default from the environment. OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT:
 * `SPAN_ONLY` and `SPAN_AND_EVENT` turn it on, `NO_CONTENT` and `EVENT_ONLY` off (only spans
 * carry content here). Unset, or set to anything else (warned once), the older
 * OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT decides: `true`, `SPAN_ONLY` or
 * `SPAN_AND_EVENT` turn it on; otherwise it is off.
 */
let warnedMode = false;

function captureFromEnv(): boolean {
  const raw = process.env.OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT;
  const mode = raw?.trim().toUpperCase();
  const spans = (v: string | undefined) => v === 'SPAN_ONLY' || v === 'SPAN_AND_EVENT';

  if (mode === 'NO_CONTENT' || mode === 'EVENT_ONLY' || spans(mode)) return spans(mode);

  // An unknown value: the older variable decides (off without it), with one warning.
  if (mode && !warnedMode) {
    warnedMode = true;
    console.warn(
      `[bunavel:telemetry] OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT=${JSON.stringify(raw)} is not one of NO_CONTENT, SPAN_ONLY, EVENT_ONLY, SPAN_AND_EVENT: ignored`,
    );
  }

  // The older variable: `true`, or one of the new values.
  const old = process.env.OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT?.trim().toUpperCase();

  return old === 'TRUE' || spans(old);
}

function captureLength(capture: unknown): number {
  const on = capture ?? captureFromEnv();

  if (on === false) return 0;

  if (on === true) return DEFAULT_CONTENT_LENGTH;

  if (typeof on !== 'object' || on === null)
    return fail('genAi.captureContent must be a boolean or { maxLength }');

  const length =
    plainObject(on, 'genAi.captureContent', ['maxLength']).maxLength ?? DEFAULT_CONTENT_LENGTH;

  if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < MIN_CONTENT_LENGTH)
    fail(`genAi.captureContent.maxLength must be an integer of at least ${MIN_CONTENT_LENGTH}`);

  return length as number;
}

function flag(value: unknown, name: string): boolean | undefined {
  if (value !== undefined && typeof value !== 'boolean') fail(`genAi.${name} must be a boolean`);

  return value as boolean | undefined;
}

/** GenAI recognition's options, validated, with the built-in endpoints after the app's. */
export function genAiOf(input: GenAiOptions | boolean | undefined): ResolvedGenAi | undefined {
  if (input === false) return undefined;

  if (input !== undefined && input !== true && (typeof input !== 'object' || input === null))
    fail('genAi must be a boolean or an options object');

  const o = (
    typeof input === 'object'
      ? plainObject(input, 'genAi', ['enabled', 'endpoints', 'matchByPath', 'captureContent'])
      : {}
  ) as GenAiOptions;

  if (flag(o.enabled, 'enabled') === false) return undefined;

  const matchByPath = flag(o.matchByPath, 'matchByPath') !== false;

  if (o.endpoints !== undefined && !Array.isArray(o.endpoints))
    fail('genAi.endpoints must be an array');

  const own = (o.endpoints ?? []).map((e, i) => compile(e, `genAi.endpoints[${i}]`));
  const byPath = matchByPath ? PATH_ENDPOINTS.map((e) => compile(e, 'genAi', true)) : [];

  return {
    endpoints: [...own, ...builtInEndpoints(), ...byPath],
    captureLength: captureLength(o.captureContent),
  };
}
