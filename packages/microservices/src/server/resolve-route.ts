import { MAX_PACKET_ID_LENGTH } from '../microservices.constants';
import { exceedsPatternLimits, routeFromWire } from '../utils/transform-pattern';

/** A request id the server takes: a finite number, or a string of bounded length. */
export const validId = (id: unknown): id is string | number =>
  (typeof id === 'number' && Number.isFinite(id)) ||
  (typeof id === 'string' && id.length <= MAX_PACKET_ID_LENGTH);

/**
 * The route a received pattern is handled under, given the routes that have a handler. A
 * pattern that is a handler's route as it is wins: a string ('1e3', which parsed as JSON
 * would be '1000'), or a non-string whose JSON is one (`{ q: 1, p: 2 }` for a handler of
 * the string '{"q":1,"p":2}'). Anything else is parsed and rebuilt with its keys sorted.
 */
export function resolveRoute(pattern: unknown, has: (route: string) => boolean): string {
  if (typeof pattern === 'string') return has(pattern) ? pattern : routeFromWire(pattern);

  if (pattern !== null && typeof pattern === 'object' && !exceedsPatternLimits(pattern)) {
    let json: string | undefined;

    try {
      json = JSON.stringify(pattern);
    } catch {}

    if (json !== undefined && has(json)) return json;
  }

  return routeFromWire(pattern);
}
