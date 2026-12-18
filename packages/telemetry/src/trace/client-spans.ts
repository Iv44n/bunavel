import type { Attributes, CallEnd, ObservedCall } from '@bunavel/core/internal';
import type { ResolvedClientTracing } from '../interfaces/resolved-telemetry-options.interface';
import { redactMessage } from '../errors/redacted-errors';
import { SpanKind, SpanStatusCode } from '../interfaces/span-data.interface';
import { sanitizeSql, summarizeSql } from '../utils/sql-statement';
import { capText, collapseValues, DEFAULT_MAX_QUERY_TEXT } from '../utils/sql-text-limits';
import { Span } from './span';
import { tracedOf } from './span-lookup';
import type { Tracer } from './tracer';

/** Database and Redis spans when the options leave them unset. */
export const DEFAULT_CLIENTS: ResolvedClientTracing = {
  db: { queryText: 'sanitized', requireParent: true, maxQueryTextLength: DEFAULT_MAX_QUERY_TEXT },
  redis: { requireParent: true, errorMessages: false },
};

const SAMPLED = 1;

/**
 * The span a query or command under `parent` would be a child of: `null` for a root span
 * (allowed by `requireParent: false`), undefined for none at all (no traced call around it
 * and a parent required, a sampled-out parent, or a sampler that never samples).
 */
export function clientParent(
  tracer: Tracer,
  op: 'db' | 'redis',
  parent: ObservedCall | undefined,
  clients: ResolvedClientTracing,
): Span | null | undefined {
  if (tracer.sampler.constant === false) return undefined;

  const traced = tracedOf(parent);

  if (traced === undefined) return clients[op].requireParent ? undefined : null;

  const span = traced.span;

  return span instanceof Span && (span.traceFlags & SAMPLED) !== 0 ? span : undefined;
}

/** A query's span name (its summary) and `db.query.*` attributes, read from its statement. */
function describeQuery(
  call: ObservedCall,
  statement: string,
  clients: ResolvedClientTracing,
): { name: string | undefined; attributes: Attributes } {
  const system = call.attributes['db.system.name'];
  const dialect = typeof system === 'string' ? system : undefined;
  const summary = summarizeSql(statement, dialect);
  const attributes: Attributes = {};

  if (summary) attributes['db.query.summary'] = summary;

  const { queryText: mode, maxQueryTextLength: max } = clients.db;

  if (mode !== false) {
    // Bulk rows collapsed, then at most 4 × max characters sanitized (a literal cut there is
    // unterminated, so redacted whole), then the result cut to max.
    const collapsed = collapseValues(statement, dialect);
    const sliced = mode !== 'raw' && collapsed.length > 4 * max;
    const text =
      mode === 'raw'
        ? collapsed
        : sanitizeSql(sliced ? collapsed.slice(0, 4 * max) : collapsed, dialect);

    // Shortened before sanitizing but short enough after: still marked as cut.
    attributes['db.query.text'] = capText(text, max, sliced);
  }

  return { name: summary, attributes };
}

/**
 * A CLIENT span for a database query or a Redis command, child of the enclosing call's span.
 * None outside a traced call (unless `requireParent: false`) and none under a sampled-out
 * parent: a query or a command starts no calls of its own, so nothing needs its ids.
 * A database span gets `db.query.summary` (its name too) and `db.query.text` from the call's
 * statement, sanitized unless `queryText: 'raw'`. They are read before the span starts, so
 * `tracing.skip` rules see them; only a root span (`requireParent: false`), which the sampler
 * may yet drop, waits to be recorded first, unless a rule could read them.
 */
export function startClientSpan(
  tracer: Tracer,
  call: ObservedCall,
  clients: ResolvedClientTracing,
): void {
  const db = call.op === 'db';
  const parent = clientParent(tracer, db ? 'db' : 'redis', call.parent, clients);

  if (parent === undefined) return;

  const statement = db ? call.statement : undefined;
  const early =
    statement !== undefined && (parent !== null || tracer.skipping)
      ? describeQuery(call, statement, clients)
      : undefined;
  const span = tracer.startSpan(
    early?.name ?? call.name,
    SpanKind.CLIENT,
    parent?.context,
    call.startNs,
    early ? { ...call.attributes, ...early.attributes } : call.attributes,
  );

  call.span = span;
  call.setTrace(span.traceId, span.spanId);

  if (early || statement === undefined || !span.isRecording()) return;

  const late = describeQuery(call, statement, clients);

  span.setAttributes(late.attributes);

  if (late.name) span.updateName(late.name);
}

/**
 * Ends a failed database or Redis span without the driver's message, which quotes values
 * (`invalid input syntax for type integer: "jane@example.com"`, a Redis command's arguments):
 * `error.type`, an `exception` event with the type only, and the database's own code
 * (`db.response.status_code`) as the status description. The error is marked (see
 * redacted-errors.ts): wherever else it is recorded, its message is left out as well. With
 * `queryText: 'raw'` (or Redis's `errorMessages: true`) it returns false: the message is
 * recorded as for any other span. True when it handled the end.
 */
export function endClientFailure(
  span: Span,
  call: ObservedCall,
  result: CallEnd,
  clients: ResolvedClientTracing,
): boolean {
  const verbose = call.op === 'db' ? clients.db.queryText === 'raw' : clients.redis.errorMessages;

  const error = result.error ?? call.error;

  if (error === undefined && !result.failed) return true;

  // A message to record: ended as any span is. A failure with no error (a MongoDB reply's
  // writeErrors) has none, so it gets its code here either way.
  if (verbose && error !== undefined) return false;

  const code =
    result.attributes?.['db.response.status_code'] ?? call.attributes['db.response.status_code'];
  const status = typeof code === 'string' ? code : undefined;
  const type =
    error instanceof Error
      ? error.name || 'Error'
      : error === undefined
        ? (status ?? '_OTHER')
        : typeof error;

  // Wherever the same error is recorded again (the span of the call it propagates to, an
  // unhandled-error span), it is described without its message too.
  redactMessage(error, status);
  span.setAttribute('error.type', type);
  span.addEvent('exception', { 'exception.type': type });
  span.setStatus(SpanStatusCode.ERROR, status ?? type);

  return true;
}
