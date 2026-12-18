import type { AttributeValue } from '@bunavel/core/internal';
import { SpanKind } from '../interfaces/span-data.interface';
import type {
  SkipPredicate,
  SpanSkipMatcher,
  SpanSkipRule,
} from '../interfaces/span-skip.interface';
import { ownAttribute as own } from './own-attribute';

const MATCHER_KEYS = new Set(['name', 'route', 'method', 'kind', 'attributes']);

function test(pattern: string | RegExp, value: unknown): boolean {
  if (typeof value !== 'string') return false;

  if (typeof pattern === 'string') return pattern === value;

  // A global or sticky RegExp keeps its position between calls: every span starts from 0.
  pattern.lastIndex = 0;

  return pattern.test(value);
}

function sameValue(expected: AttributeValue | RegExp, value: AttributeValue | undefined): boolean {
  if (expected instanceof RegExp) return test(expected, value);

  if (Array.isArray(expected))
    return (
      Array.isArray(value) &&
      value.length === expected.length &&
      expected.every((item, i) => item === value[i])
    );

  return expected === value;
}

const isPattern = (v: unknown): v is string | RegExp =>
  typeof v === 'string' || v instanceof RegExp;

const isAttributeValue = (v: unknown): boolean =>
  typeof v === 'string' ||
  typeof v === 'number' ||
  typeof v === 'boolean' ||
  v instanceof RegExp ||
  (Array.isArray(v) && v.every((x) => typeof x === 'string'));

/** Throws unless the matcher has one constraint or more, each of the right type. */
function validateMatcher(m: SpanSkipMatcher, at: string): void {
  const fail = (what: string): never => {
    throw new Error(`TelemetryModule: ${at}${what}`);
  };

  const record = m as Record<string, unknown>;
  const keys = Object.keys(record);

  for (const k of keys) {
    if (!MATCHER_KEYS.has(k)) fail(`.${k} is not a matcher field`);

    // Dropping it would widen the rule: `{ route: process.env.UNSET, method: 'GET' }` would
    // skip every GET.
    if (record[k] === undefined) fail(`.${k} is undefined`);
  }

  if (keys.length === 0) fail(' needs one or more of name, route, method, kind, attributes');

  if (m.name !== undefined && !isPattern(m.name)) fail('.name must be a string or a RegExp');

  if (m.route !== undefined && !isPattern(m.route)) fail('.route must be a string or a RegExp');

  if (
    m.method !== undefined &&
    !(
      typeof m.method === 'string' ||
      (Array.isArray(m.method) &&
        m.method.length > 0 &&
        m.method.every((x) => typeof x === 'string'))
    )
  )
    fail('.method must be a string or a non-empty list of strings');

  if (
    m.kind !== undefined &&
    !(
      typeof m.kind === 'number' ||
      (Array.isArray(m.kind) && m.kind.length > 0 && m.kind.every((x) => typeof x === 'number'))
    )
  )
    fail('.kind must be a SpanKind or a non-empty list of them');

  const kindList: readonly number[] =
    m.kind === undefined ? [] : typeof m.kind === 'number' ? [m.kind] : m.kind;

  if (kindList.some((k) => !Number.isInteger(k) || k < 1 || k > 5))
    fail(
      `.kind must be SpanKind from bunavel/telemetry (1 to 5)${kindList.includes(0) ? ": @opentelemetry/api's SpanKind counts from 0" : ''}`,
    );

  if (m.attributes !== undefined) {
    const a = m.attributes as unknown;

    if (typeof a !== 'object' || a === null || Array.isArray(a) || Object.keys(a).length === 0)
      fail('.attributes must be a non-empty object');

    for (const [k, v] of Object.entries(a as object))
      if (!isAttributeValue(v))
        fail(`.attributes['${k}'] must be a string, number, boolean, string list or RegExp`);
  }
}

function compileMatcher(m: SpanSkipMatcher, at: string): SkipPredicate {
  validateMatcher(m, at);

  const methods =
    m.method === undefined
      ? undefined
      : new Set((typeof m.method === 'string' ? [m.method] : m.method).map((x) => x.toUpperCase()));
  // A route or method rule means incoming requests and messages: an outgoing call (a fetch
  // with method GET) isn't skipped unless `kind` says so.
  const kinds =
    m.kind !== undefined
      ? new Set(typeof m.kind === 'number' ? [m.kind] : m.kind)
      : m.route !== undefined || m.method !== undefined
        ? new Set<SpanKind>([SpanKind.SERVER, SpanKind.CONSUMER])
        : undefined;
  const attributes = m.attributes ? Object.entries(m.attributes) : undefined;

  return (span) => {
    if (m.name !== undefined && !test(m.name, span.name)) return false;

    if (m.route !== undefined && !test(m.route, own(span.attributes, 'http.route'))) return false;

    if (methods) {
      const method = own(span.attributes, 'http.request.method');

      if (typeof method !== 'string' || !methods.has(method.toUpperCase())) return false;
    }

    if (kinds && !kinds.has(span.kind)) return false;

    if (attributes)
      for (const [key, expected] of attributes)
        if (!sameValue(expected, own(span.attributes, key))) return false;

    return true;
  };
}

/** The warning for a predicate that returned something other than a boolean; never throws. */
function notAnAnswer(result: unknown): string {
  let thenable = false;

  try {
    thenable = typeof (result as { then?: unknown }).then === 'function';
  } catch {
    // A `then` getter that throws: not a Promise this code can tell.
  }

  if (thenable)
    return '[bunavel:telemetry] a tracing.skip predicate returned a Promise: it must decide synchronously (nothing is skipped by it)';

  let shown: string;

  try {
    shown = JSON.stringify(result) ?? '';
  } catch {
    // A BigInt, a cycle, a toJSON() that throws.
    shown = typeof result === 'bigint' ? `${result}n` : '';
  }

  return `[bunavel:telemetry] a tracing.skip predicate returned ${typeof result}${shown ? ` ${shown}` : ''}: only true skips`;
}

/**
 * One predicate for the `tracing.skip` rules (any rule matching skips), or undefined when there
 * are none. A predicate that throws skips nothing.
 */
export function compileSkip(
  input: SpanSkipRule | readonly SpanSkipRule[] | undefined,
): SkipPredicate | undefined {
  if (input === undefined) return undefined;

  const rules = (Array.isArray(input) ? input : [input]) as readonly SpanSkipRule[];

  if (rules.length === 0) return undefined;

  const predicates = rules.map((rule, i): SkipPredicate => {
    const at = `tracing.skip[${i}]`;

    if (typeof rule === 'function') return rule;

    if (typeof rule !== 'object' || rule === null || Array.isArray(rule))
      throw new Error(`TelemetryModule: ${at} must be a matcher object or a function`);

    return compileMatcher(rule, at);
  });

  let warned = false;
  let warnedThrow = false;

  return (span) => {
    for (const p of predicates) {
      let result: unknown;

      try {
        result = p(span);
      } catch (error) {
        // A rule that throws is a rule that didn't match: tracing goes on.
        if (!warnedThrow) {
          warnedThrow = true;
          console.warn(
            '[bunavel:telemetry] a tracing.skip predicate threw (it skips nothing):',
            error instanceof Error ? error.message : error,
          );
        }

        continue;
      }

      // Only `true` skips: a Promise (an async predicate) or a truthy value is no answer.
      if (result === true) return true;

      if (!warned && result !== false && result !== undefined && result !== null) {
        warned = true;
        console.warn(notAnAnswer(result));
      }
    }

    return false;
  };
}
