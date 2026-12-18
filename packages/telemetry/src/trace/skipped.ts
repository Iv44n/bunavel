import type { SpanContext } from '../interfaces/span-context.interface';

/**
 * Set on the context of a span a `tracing.skip` rule skipped. On the object itself, so every
 * app's tracer in the process sees it: a span started under it by another app is skipped too,
 * and no trace gets a span whose parent was never exported.
 */
const SKIPPED = Symbol('bunavel.skipped');

/** Marks `ctx` as the context of a skipped span. */
export function markSkipped(ctx: SpanContext): void {
  (ctx as SpanContext & { [SKIPPED]?: true })[SKIPPED] = true;
}

/** Whether `ctx` is the context of a skipped span. */
export function isSkipped(ctx: SpanContext): boolean {
  return (ctx as { [SKIPPED]?: true })[SKIPPED] === true;
}
