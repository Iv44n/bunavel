const UNCACHEABLE_DIRECTIVES = new Set(['no-store', 'private', 'no-cache']);

/**
 * Why a response may not be stored and replayed to other clients, or undefined when it may.
 *
 * - 'response': its status isn't a success (2xx but 206, a range of the content). That is
 *   this one response's: the next may well be cacheable.
 * - 'route': the route marked it `no-store`, `private` or `no-cache` in Cache-Control, set
 *   a cookie, answered an event stream, or varies on a header the key doesn't hold
 *   (`varied`; Accept-Encoding is fine, the body stored is never encoded per client;
 *   `Vary: *` never is).
 */
export function uncacheableReason(
  status: number,
  headers: Headers,
  varied: ReadonlySet<string>,
): 'route' | 'response' | undefined {
  if (status < 200 || status >= 300 || status === 206) return 'response';

  if (headers.has('set-cookie')) return 'route';

  if ((headers.get('content-type') ?? '').toLowerCase().startsWith('text/event-stream'))
    return 'route';

  for (const name of (headers.get('vary') ?? '').split(',')) {
    const h = name.trim().toLowerCase();

    if (h !== '' && h !== 'accept-encoding' && !varied.has(h)) return 'route';
  }

  for (const directive of (headers.get('cache-control') ?? '').split(',')) {
    const name = directive.split('=')[0]!.trim().toLowerCase();

    if (UNCACHEABLE_DIRECTIVES.has(name)) return 'route';
  }

  return undefined;
}
