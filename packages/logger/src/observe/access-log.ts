import type { CallEnd, ObservedCall } from '@bunavel/core/internal';
import type { ResolvedAccessLog } from '../interfaces/resolved-logger-options.interface';
import type { Logger } from '../logger';
import { LEVELS } from '../logger.constants';
import { HttpAccessLog } from './http-access-log';

const ms = (ns: number): number => Math.round(ns / 1e4) / 100;

function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** Context names on access log lines, by kind of call. */
const CONTEXT: Record<string, string> = {
  http: 'http',
  rpc: 'rpc',
  event: 'event',
  job: 'job',
  schedule: 'schedule',
  command: 'cqrs',
  query: 'cqrs',
  'cqrs.event': 'cqrs',
};

/**
 * Writes one line per ended call, where configured: HTTP requests (5xx error, 4xx warn),
 * microservice messages, jobs, scheduled runs and CQRS handlers (failed ones as errors).
 */
export class AccessLog {
  private readonly loggers = new Map<string, Logger>();
  private readonly httpLog: HttpAccessLog | undefined;

  constructor(
    private readonly root: Logger,
    private readonly config: ResolvedAccessLog,
  ) {
    this.httpLog = config.http && new HttpAccessLog(root.child('http'), config.http);
  }

  private logger(op: string): Logger {
    let l = this.loggers.get(op);

    if (!l) this.loggers.set(op, (l = this.root.child(CONTEXT[op] ?? op)));

    return l;
  }

  end(call: ObservedCall, result: CallEnd): void {
    // Outgoing calls (a client's requests, its emitted events) are the other side's to log.
    if (call.kind === 'client' || call.kind === 'producer' || call.op === 'span') return;

    if (call.op === 'http') return this.httpLog?.end(call, result);

    const config =
      call.op === 'rpc'
        ? this.config.rpc
        : call.op === 'event'
          ? this.config.events
          : call.op === 'job'
            ? this.config.jobs
            : call.op === 'schedule'
              ? this.config.schedule
              : call.op === 'command' || call.op === 'query' || call.op === 'cqrs.event'
                ? this.config.cqrs
                : undefined;

    if (!config) return;

    const failed = result.error !== undefined || result.failed === true;
    const level = result.error !== undefined ? LEVELS.error : failed ? LEVELS.warn : config.level;
    // 'deferred' (a job BullMQ moved by throwing) is neither: logged at the usual level.
    const outcome = failed ? 'failed' : (result.outcome ?? 'ok');
    const a = call.attributes;
    const durationMs = ms(call.durationNs);
    const fields: Record<string, unknown> = { outcome, durationMs };
    const system = str(a['messaging.system']) ?? str(a['rpc.system']);

    if (system) fields.transport = system;

    const id = a['messaging.message.id'];

    if (id !== undefined) fields.id = id;

    const label = system && call.op !== 'job' ? `${system.toUpperCase()} ${call.name}` : call.name;

    this.logger(call.op).write(
      level,
      { msg: `${label} ${outcome} in ${durationMs}ms`, err: result.error, fields },
      call,
    );
  }
}
