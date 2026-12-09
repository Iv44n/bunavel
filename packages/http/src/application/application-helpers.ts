import type { BunRequest, HTMLBundle } from 'bun';
import { htmlDef } from '../http/html/html';
import type { HtmlDef, HtmlOptions } from '../http/html/html.interface';
import type { HeldScopes } from '../http/compiler/held-scopes';
import type { Match } from '../http/router/router';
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
