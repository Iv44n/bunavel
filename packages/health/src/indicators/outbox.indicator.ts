import { HealthCheckError } from '../errors/health-check.error';
import type { HealthData } from '../health.types';
import type { HealthIndicator, IndicatorOptions } from '../interfaces/indicator.interface';
import { defineIndicator, required } from '../utils/define-indicator';
import { loadOutbox } from '../utils/peers';

export interface OutboxCheckOptions extends IndicatorOptions {
  /** Down when more messages than this are pending (due, scheduled or in flight). */
  maxBacklog?: number;
  /** Down when the oldest due message is older than this many ms (scheduled or backing-off ones don't count). */
  maxOldestPendingAgeMs?: number;
  /** Down when a ready message has waited longer than this many ms past its due time. */
  maxLagMs?: number;
  /** Down when more messages than this are dead-lettered. Default: dead letters don't count. */
  maxDead?: number;
}

function limit(where: string, name: string, value: unknown): number | undefined {
  if (value === undefined) return undefined;

  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
    throw new Error(`${where}: ${name} must be a number >= 0, got ${String(value)}`);

  return value;
}

/**
 * The OutboxModule backlog (`@bunavel/outbox`, one stats query): reports `pending`,
 * `ready`, `inFlight`, `dead`, `oldestPendingAgeMs` and `lagMs`, and is down when any limit
 * you set is passed (or the query fails). No limits means up while the table answers.
 * Default name: `outbox`.
 */
export function outboxCheck(options: OutboxCheckOptions = {}): HealthIndicator {
  const where = 'outboxCheck()';
  const maxBacklog = limit(where, 'maxBacklog', options.maxBacklog);
  const maxAge = limit(where, 'maxOldestPendingAgeMs', options.maxOldestPendingAgeMs);
  const maxLag = limit(where, 'maxLagMs', options.maxLagMs);
  const maxDead = limit(where, 'maxDead', options.maxDead);

  return defineIndicator(where, 'outbox', options, async (ctx) => {
    const { Outbox } = await loadOutbox();
    const outbox = required(ctx.resolve(Outbox), 'OutboxModule');
    const stats = await outbox.stats();
    const data: HealthData = { ...stats };
    const over: string[] = [];

    if (maxBacklog !== undefined && stats.pending > maxBacklog)
      over.push(`backlog ${stats.pending} > ${maxBacklog}`);

    if (maxAge !== undefined && (stats.oldestPendingAgeMs ?? 0) > maxAge)
      over.push(`oldest pending ${stats.oldestPendingAgeMs}ms > ${maxAge}ms`);

    if (maxLag !== undefined && stats.lagMs > maxLag)
      over.push(`lag ${stats.lagMs}ms > ${maxLag}ms`);

    if (maxDead !== undefined && stats.dead > maxDead)
      over.push(`dead letters ${stats.dead} > ${maxDead}`);

    if (over.length > 0) throw new HealthCheckError(over.join('; '), data);

    return data;
  });
}
