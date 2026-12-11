import { isRecord } from './is-record.util';

/** Copy `value`, replacing every `$ref` string with `rewrite(ref)`. */
export function mapRefs(value: unknown, rewrite: (ref: string) => string): unknown {
  if (Array.isArray(value)) return value.map((v) => mapRefs(v, rewrite));

  if (!isRecord(value)) return value;

  const out: Record<string, unknown> = {};

  for (const [k, v] of Object.entries(value)) {
    out[k] = k === '$ref' && typeof v === 'string' ? rewrite(v) : mapRefs(v, rewrite);
  }

  return out;
}
