import { type AttributeValue, attributeValue, originMs } from '@bunavel/core/internal';
import type { SpanAttributes } from '../interfaces/span-data.interface';

/**
 * OTLP span flags: 0x100 (whether the parent is remote is known), 0x200 (it is: the parent
 * came in a traceparent), and the sampled bit.
 */
export function spanFlags(s: { traceFlags: number; parentRemote?: boolean }): number {
  return 0x100 | (s.parentRemote ? 0x200 : 0) | (s.traceFlags & 1);
}

const PAD = ['', '0', '00', '000', '0000', '00000'];
let lastMs = -1;
let lastMsText = '';

/** A Bun.nanoseconds() value as OTLP's `timeUnixNano` (a decimal string: JSON can't hold uint64). */
export function toUnixNano(ns: number, origin = originMs()): string {
  // Bun.nanoseconds() plus the epoch offset (core's, re-anchored to the wall clock each
  // second, unless the caller kept the one of its start), as whole milliseconds and the
  // nanoseconds past them: no BigInt.
  const originWhole = Math.floor(origin);
  const total = Math.round(ns) + Math.round((origin - originWhole) * 1e6);
  const ms = originWhole + Math.floor(total / 1e6);

  // Spans ending in one millisecond share its text: formatting a 13-digit number costs.
  if (ms !== lastMs) {
    lastMs = ms;
    lastMsText = String(ms);
  }

  const rest = String(total % 1e6);

  return lastMsText + PAD[6 - rest.length] + rest;
}

/** OTLP JSON's AnyValue. */
export type AnyValue =
  | { stringValue: string }
  | { boolValue: boolean }
  | { intValue: string }
  | { doubleValue: number }
  | { arrayValue: { values: AnyValue[] } };

export function anyValue(raw: AttributeValue): AnyValue | undefined {
  // Defensive (see attributeValue()): normalised, or undefined to leave it out.
  const value = attributeValue(raw);

  if (value === undefined) return undefined;

  if (typeof value === 'string') return { stringValue: value };

  if (typeof value === 'boolean') return { boolValue: value };

  if (typeof value === 'number')
    // Past 2^53 a number isn't an exact integer (and 1e21 prints as "1e+21"): a double.
    return Number.isSafeInteger(value) ? { intValue: String(value) } : { doubleValue: value };

  return { arrayValue: { values: value.map((v) => ({ stringValue: v })) } };
}

export type KeyValue = { key: string; value: AnyValue };

export function keyValues(
  attributes: SpanAttributes | Record<string, AttributeValue | undefined> | undefined,
): KeyValue[] {
  const out: KeyValue[] = [];

  if (!attributes) return out;

  for (const key in attributes) {
    const value = attributes[key];
    const any = value === undefined ? undefined : anyValue(value);

    if (any !== undefined) out.push({ key, value: any });
  }

  return out;
}
