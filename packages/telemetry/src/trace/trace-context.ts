import type { SpanContext } from '../interfaces/span-context.interface';
import { markPropagated } from './propagated';

const TRACEPARENT = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})(?:-.*)?$/;
const ZERO_TRACE = '0'.repeat(32);
const ZERO_SPAN = '0'.repeat(16);
/** W3C tracestate limits: 32 list members, 512 characters kept. */
const MAX_STATE_MEMBERS = 32;
const MAX_STATE_LENGTH = 512;
const STATE_MEMBER =
  /^[a-z0-9][_0-9a-z\-*/@]{0,255}=[\x20-\x2b\x2d-\x3c\x3e-\x7e]{0,255}[\x21-\x2b\x2d-\x3c\x3e-\x7e]$/;

export const TRACEPARENT_HEADER = 'traceparent';
export const TRACESTATE_HEADER = 'tracestate';

/**
 * A W3C `traceparent` read into a span context, or undefined when it is malformed: wrong
 * shape, all-zero ids, or version `ff`. A later version is read by its first four fields,
 * as the spec asks.
 */
export function parseTraceparent(
  value: string | null | undefined,
  state?: string | null,
): SpanContext | undefined {
  if (!value) return undefined;

  const m = TRACEPARENT.exec(value.trim().toLowerCase());

  if (!m) return undefined;

  const [, version, traceId, spanId, flags] = m;

  if (version === 'ff' || traceId === ZERO_TRACE || spanId === ZERO_SPAN) return undefined;

  // Version 00 has exactly four fields.
  if (version === '00' && value.trim().length !== 55) return undefined;

  return {
    traceId: traceId!,
    spanId: spanId!,
    traceFlags: Number.parseInt(flags!, 16) & 1,
    traceState: parseTracestate(state),
    isRemote: true,
  };
}

/** `00-<trace id>-<span id>-<flags>`. */
export function formatTraceparent(ctx: SpanContext): string {
  // A span whose context leaves the process is never folded by `tracing.collapse`.
  markPropagated(ctx);

  return `00-${ctx.traceId}-${ctx.spanId}-${ctx.traceFlags & 1 ? '01' : '00'}`;
}

/** A tracestate header kept as received when valid (members checked, size capped), else dropped. */
export function parseTracestate(value: string | null | undefined): string | undefined {
  if (!value) return undefined;

  const members = value
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);

  if (members.length === 0 || members.length > MAX_STATE_MEMBERS) return undefined;

  if (!members.every((m) => STATE_MEMBER.test(m))) return undefined;

  let out = '';

  for (const m of members) {
    const next = out ? `${out},${m}` : m;

    if (next.length > MAX_STATE_LENGTH) break;

    out = next;
  }

  return out || undefined;
}
