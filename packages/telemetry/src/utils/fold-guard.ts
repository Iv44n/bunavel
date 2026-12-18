import { SpanStatusCode } from '../interfaces/span-data.interface';
import { isReferenced } from '../trace/propagated';
import type { Span } from '../trace/span';

/**
 * Whether the collapse stage must keep a span whole: failed, with events or links, or pointed
 * at (a child, a propagated context, a link; see isReferenced).
 */
export function keepsWhole(span: Span): boolean {
  return (
    span.status.code === SpanStatusCode.ERROR ||
    span.events.length > 0 ||
    span.links.length > 0 ||
    isReferenced(span.context)
  );
}
