import {
  type CallEnd,
  httpDetails,
  type ObservedCall,
  readableHeaders,
} from '@bunavel/core/internal';
import { quote } from '../format/json-text';
import type { ResolvedAccessLog } from '../interfaces/resolved-logger-options.interface';
import type { Logger } from '../logger';
import { LEVELS } from '../logger.constants';

type HttpConfig = NonNullable<ResolvedAccessLog['http']>;

/** The keys an HTTP access line writes itself. */
const LINE_KEYS = new Set([
  'method',
  'path',
  'route',
  'status',
  'durationMs',
  'bytes',
  'userAgent',
]);

/** The response's Content-Length, when it has one (Bun sets it only when sending, mostly). */
function bytesOf(result: CallEnd): number | undefined {
  if (result.bytes !== undefined) return result.bytes;

  // Never a file body's headers: reading them would turn a slice's 206 into a 200 (its size
  // isn't known here then, Bun sets it when sending).
  const res = result.response;
  const length = res ? readableHeaders(res)?.get('content-length') : undefined;

  if (!length) return undefined;

  // A malformed header (not a number) is left out rather than written as null.
  const n = Number(length);

  return Number.isFinite(n) ? n : undefined;
}

/**
 * One line per HTTP request: `GET /users/7 200 1.23ms` with method, path, route template,
 * status and duration (5xx at error, 4xx at warn). It runs on every request, so with a JSON
 * destination the line is written straight from these values (all plain strings and
 * numbers), without a record or a sanitizing pass.
 */
export class HttpAccessLog {
  /** Route templates, quoted for JSON once each. */
  private readonly routes = new Map<string, string>();

  constructor(
    private readonly logger: Logger,
    private readonly config: HttpConfig,
  ) {}

  private clashes: boolean | undefined;

  /**
   * Whether the logger's base fields use a key the line writes itself (`path`, `status`...):
   * the direct path can't merge them, so such lines take the record path, which keeps the
   * base field as `_path`. Decided once.
   */
  private baseClashes(): boolean {
    return (this.clashes ??= Object.keys(this.logger.fields()).some((k) => LINE_KEYS.has(k)));
  }

  private quotedRoute(route: string): string {
    let q = this.routes.get(route);

    if (q === undefined) {
      q = quote(route);

      if (this.routes.size < 10_000) this.routes.set(route, q);
    }

    return q;
  }

  end(call: ObservedCall, result: CallEnd): void {
    const { logger, config } = this;
    const status = result.status ?? (result.error !== undefined ? 500 : 200);
    const level = status >= 500 ? LEVELS.error : status >= 400 ? LEVELS.warn : config.level;

    if (logger.core.levelValue > level) return;

    const details = httpDetails(call);
    const path = details ? details.path : call.name;

    if (config.skip(path)) return;

    const a = call.attributes;
    const method = typeof a['http.request.method'] === 'string' ? a['http.request.method'] : '';
    const route = typeof a['http.route'] === 'string' ? a['http.route'] : undefined;
    const showRoute = route !== undefined && route !== path;
    // Formatted once: number to string is not free.
    const duration = String(Math.round(call.durationNs / 1e4) / 100);
    const bytes = config.bytes ? bytesOf(result) : undefined;
    const userAgent = config.userAgent ? details?.userAgent : undefined;
    const err = status >= 500 ? call.error : undefined;
    const msg = `${method} ${path} ${status} ${duration}ms`;

    if (err === undefined && !this.baseClashes() && logger.core.direct(level, call)) {
      // No record and no sanitizer here: the path and user agent (the client's own text) are
      // cut and redacted as a record's would be (a token in a path, credentials in a UA).
      const cleanPath = logger.core.clean(path);
      const qPath = quote(cleanPath);
      let fields = `${logger.fieldsJson()},"method":"${method}","path":${qPath}`;

      if (showRoute) fields += `,"route":${this.quotedRoute(route)}`;

      fields += `,"status":${status},"durationMs":${duration}`;

      if (bytes !== undefined) fields += `,"bytes":${bytes}`;

      if (userAgent) fields += `,"userAgent":${quote(logger.core.clean(userAgent))}`;

      const cleanMsg = cleanPath === path ? msg : `${method} ${cleanPath} ${status} ${duration}ms`;
      // The path needed no escaping, so neither does the message (made of it and numbers).
      const qMsg = qPath.length === cleanPath.length + 2 ? `"${cleanMsg}"` : quote(cleanMsg);

      logger.core.writeDirect(level, logger.quotedContext(), qMsg, fields, call);

      return;
    }

    const fields: Record<string, unknown> = { method, path };

    if (showRoute) fields.route = route;

    fields.status = status;
    fields.durationMs = Number(duration);

    if (bytes !== undefined) fields.bytes = bytes;

    if (userAgent) fields.userAgent = userAgent;

    logger.write(level, { msg, err, fields }, call);
  }
}
