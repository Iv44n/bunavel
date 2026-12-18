import type { ResolvedClientTracing } from '../interfaces/resolved-telemetry-options.interface';
import type { TracingInstrumentation } from '../interfaces/telemetry-module-options.interface';
import { DEFAULT_MAX_QUERY_TEXT } from './sql-text-limits';

const where = (path: string) => `TelemetryModule: tracing.instrument.${path}`;

/** `instrument.db` or `instrument.redis` as an object of options: `{}` for true or unset. */
function section(value: unknown, path: string): Record<string, unknown> {
  if (value === undefined || typeof value === 'boolean') return {};

  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error(`${where(path)} must be a boolean or an object of options`);

  return value as Record<string, unknown>;
}

function flag(o: Record<string, unknown>, key: string, path: string, fallback: boolean): boolean {
  const value = o[key];

  if (value === undefined) return fallback;

  if (typeof value !== 'boolean') throw new Error(`${where(`${path}.${key}`)} must be a boolean`);

  return value;
}

/** The database and Redis span options, validated, with their defaults. */
export function clientsOf(i: TracingInstrumentation): ResolvedClientTracing {
  const db = section(i.db, 'db');
  const redis = section(i.redis, 'redis');
  const queryText = db.queryText ?? 'sanitized';

  if (queryText !== 'sanitized' && queryText !== 'raw' && queryText !== false)
    throw new Error(`${where('db.queryText')} must be 'sanitized', 'raw' or false`);

  const max = db.maxQueryTextLength ?? DEFAULT_MAX_QUERY_TEXT;

  if (typeof max !== 'number' || !Number.isInteger(max) || max <= 0)
    throw new Error(`${where('db.maxQueryTextLength')} must be a positive integer`);

  return {
    db: {
      queryText,
      requireParent: flag(db, 'requireParent', 'db', true),
      maxQueryTextLength: max,
    },
    redis: {
      requireParent: flag(redis, 'requireParent', 'redis', true),
      errorMessages: flag(redis, 'errorMessages', 'redis', false),
    },
  };
}
