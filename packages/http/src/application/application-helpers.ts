import type { Instrumentation } from '@bunavel/core/internal';
import type { BunRequest, HTMLBundle } from 'bun';
import { htmlDef } from '../http/html/html';
import type { HtmlDef, HtmlOptions } from '../http/html/html.interface';
import type { HeldScopes } from '../http/compiler/held-scopes';
import type { Context } from '../http/context';
import type { ErrorMapper } from '../http/error-mapping/error-mapper.interface';
import type { Match } from '../http/router/router';
import { staticDef } from '../http/static/static-def';
import type { StaticAssetsOptions } from '../http/static/static.interface';
import { unreadableFile } from '../utils/file-responses';
import { inProcessServer } from '../utils/in-process-server';
import { uncaught } from '../utils/uncaught';
import { withCookies } from '../utils/with-cookies';
import { withRouteFields } from '../utils/with-route-fields';

/** app.handle()'s request: a path is read against http://localhost. */
export function toRequest(input: Request | string, init?: RequestInit): Request {
  return typeof input === 'string'
    ? new Request(input.startsWith('/') ? `http://localhost${input}` : input, init)
    : init
      ? new Request(input, init)
      : input;
}

/** app.handle(): runs the matched handler as Bun.serve would answer the request. */
export async function dispatchInProcess(request: Request, match: Match): Promise<Response> {
  const cookies = withRouteFields(request, match.params);
  let response: Response | undefined;

  try {
    response = await match.handler(request as BunRequest, inProcessServer);
  } catch (error) {
    // Bun still applies cookie changes to its error response; so do we.
    response = uncaught(error);
  }

  if (!response) return new Response('Expected a WebSocket upgrade', { status: 426 });

  // A returned Bun.file() that can't be read: 404 or 403, as Bun.serve answers it.
  response = (await unreadableFile(response)) ?? response;
  response = withCookies(response, cookies);

  if (request.method === 'HEAD') {
    response = new Response(null, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  }

  return response;
}

/** app.useHtml()'s pages, from either of its signatures. */
export function htmlDefsOf(
  compiled: boolean,
  pathOrPages: string | Record<string, HTMLBundle>,
  pageOrOptions?: HTMLBundle | HtmlOptions,
  maybeOptions?: HtmlOptions,
): HtmlDef[] {
  const single = typeof pathOrPages === 'string';
  const pages: Array<[string, unknown]> = single
    ? [[pathOrPages, pageOrOptions]]
    : Object.entries(pathOrPages);
  const options: HtmlOptions | undefined = single ? maybeOptions : (pageOrOptions as HtmlOptions);

  if (compiled) {
    throw new Error(
      `useHtml('${pages[0]?.[0]}') must be called before listen(), init() or handle()`,
    );
  }

  // With a map, the options belong to its wildcard pages: there must be one.
  if (!single && options?.exclude !== undefined && !pages.some(([p]) => p.endsWith('/*'))) {
    throw new Error(
      `useHtml({ ${pages.map(([p]) => `'${p}'`).join(', ')} }): 'exclude' only applies to a wildcard page like '/*'`,
    );
  }

  return pages.map(([path, page]) =>
    htmlDef(path, page, single || path.endsWith('/*') ? options : undefined),
  );
}

/**
 * close()'s stop: the server's (requests in flight), then the request scopes still held by
 * work an abort left running, within the rest of `timeout` (0 or less: no wait); those still
 * waiting then end. Undefined when neither waits.
 */
export function stopThenIdle(
  stopping: Promise<void> | undefined,
  held: HeldScopes,
  timeout: number,
): Promise<void> | undefined {
  if (!stopping && held.size === 0) return undefined;

  const started = performance.now();

  return (async () => {
    await stopping;
    await held.idle(timeout - (performance.now() - started));
    // Not left waiting past close(): their onRequestDestroy hooks run before the shutdown hooks.
    held.endAll();
  })();
}

/** useStaticAssets()'s definition, refused after compiling or for a prefix already served. */
export function newStaticDef(
  compiled: boolean,
  statics: ReadonlyArray<ReturnType<typeof staticDef>>,
  dir: string,
  options: StaticAssetsOptions | undefined,
): ReturnType<typeof staticDef> {
  if (compiled)
    throw new Error(`useStaticAssets('${dir}') must be called before listen(), init() or handle()`);

  const def = staticDef(dir, options);

  if (statics.some((d) => d.key === def.key && (def.key !== undefined || d.dir === def.dir))) {
    throw new Error(`useStaticAssets('${dir}'): '${def.prefix || '/'}' is already served`);
  }

  return def;
}

/** The default app.onUnhandledError: the app's logger (with the request id), else the console. */
export function logUnhandled(instrumentation: Instrumentation, error: unknown, ctx: Context): void {
  const where = `${ctx.route.method} ${ctx.route.path}`;
  const logger = instrumentation.logger;

  if (logger) return logger.forContext('bunavel:http').error(`Unhandled error in ${where}`, error);

  const id = ctx.requestId === undefined ? '' : ` [${ctx.requestId}]`;

  console.error(`[bunavel] Unhandled error in ${where}${id}:`, error);
}

/** app.useHtml(): its pages, unless a path already serves one. */
export function addHtml(pages: HtmlDef[], defs: HtmlDef[]): void {
  for (const def of defs) {
    if (pages.some((d) => d.path === def.path)) {
      throw new Error(`useHtml('${def.path}'): '${def.path}' already serves an HTML page`);
    }

    pages.push(def);
  }
}

/** app.mapErrors()'s arguments, checked. */
export function checkMappers(mappers: ErrorMapper[]): ErrorMapper[] {
  for (const m of mappers) {
    if (typeof m !== 'function') throw new Error('app.mapErrors(): expected mapper functions');
  }

  return mappers;
}
