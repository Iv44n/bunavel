import type { SpanContext } from '../interfaces/span-context.interface';

/**
 * Set on a span's own context when something points at it: a child started under it (by any
 * app's tracer in the process), its context written into a `traceparent`, or a link to it. A
 * collapse stage never folds such a span. On the object itself, so it is never evicted.
 */
const REFERENCED = Symbol('bunavel.referenced');

/**
 * Contexts of spans a collapse stage could still fold, by span id: sampled spans with a local
 * parent while open, and fold candidates while held. A reference that carries only the id (a
 * link, a context rebuilt as a new object) finds the span here and flags its context.
 */
const live = new Map<string, SpanContext>();

/** Spans tracked in `live` at most; past it, a reference to an untracked one falls back to `referenced`. */
const MAX_LIVE = 65_536;

/**
 * Ids referenced while no span of theirs was in `live` (a span of another process, one
 * already exported, or one `live` had no room for), with when they were noted (ms, oldest
 * first). Shared by every app in the process.
 */
const referenced = new Map<string, number>();

/**
 * Past this many, ids older than the hold window are let go (oldest first); younger ones stay,
 * up to MAX_REFERENCED_HARD, the memory bound, past which the oldest goes whatever its age.
 */
const MAX_REFERENCED = 16_384;
const MAX_REFERENCED_HARD = 131_072;

/** The grace of each collapse stage running: with none, nothing needs noting. */
const graces: number[] = [];

/**
 * A collapse stage starts, holding candidates `graceMs` (0.5 s by default): references are
 * noted until the returned function is called.
 */
export function trackPropagation(graceMs = 0): () => void {
  graces.push(graceMs);
  let released = false;

  return () => {
    if (released) return;

    released = true;
    graces.splice(graces.indexOf(graceMs), 1);

    // No stage left: nothing can be folded, so nothing needs remembering.
    if (graces.length === 0) {
      live.clear();
      referenced.clear();
    }
  };
}

/** Whether a collapse stage runs anywhere in the process. */
export function collapsing(): boolean {
  return graces.length > 0;
}

/**
 * How long a noted id is kept for sure: up to two graces (a candidate is held a grace, then
 * settles at the next sweep, a grace later), of the stage that holds longest.
 */
function holdWindowMs(): number {
  let max = 0;

  for (const g of graces) if (g > max) max = g;

  return 2 * max;
}

/** Tracks a context a collapse stage could fold (Tracer: an open span; a stage: a held one). */
export function trackLive(ctx: SpanContext): void {
  if (graces.length > 0 && live.size < MAX_LIVE) live.set(ctx.spanId, ctx);
}

/** Stops tracking `ctx` (its span ended, or its candidate settled). */
export function untrackLive(ctx: SpanContext): void {
  if (live.size > 0 && live.get(ctx.spanId) === ctx) live.delete(ctx.spanId);
}

function note(spanId: string): void {
  const target = live.get(spanId);

  if (target && markParent(target)) return;

  const now = performance.now();

  referenced.delete(spanId);
  referenced.set(spanId, now);

  if (referenced.size <= MAX_REFERENCED) return;

  // Only ids older than the hold window go (or any, past the hard cap): a candidate still
  // waiting out its grace never loses its reference to a burst of others.
  const before = now - holdWindowMs();

  for (const [id, at] of referenced) {
    if (referenced.size <= MAX_REFERENCED) break;

    if (at > before && referenced.size <= MAX_REFERENCED_HARD) break;

    referenced.delete(id);
  }
}

/** Flags `ctx` as pointed at (a child started under it); false for a frozen object. */
export function markParent(ctx: SpanContext): boolean {
  try {
    (ctx as SpanContext & { [REFERENCED]?: true })[REFERENCED] = true;

    return true;
  } catch {
    return false;
  }
}

/**
 * Notes that `ctx` left the process (formatTraceparent() calls it): only while a collapse stage
 * runs, and only for a sampled context (an unsampled span is never folded, never exported). A
 * context rebuilt as a new object reaches its span through `live`.
 */
export function markPropagated(ctx: SpanContext): void {
  if (graces.length === 0 || typeof ctx?.spanId !== 'string' || !(ctx.traceFlags & 1)) return;

  // The span's own context, tracked: the flag is enough. Else (a copy, or a span `live`
  // doesn't track) the id is noted too.
  if (markParent(ctx) && live.get(ctx.spanId) === ctx) return;

  note(ctx.spanId);
}

/** Notes a link's target (Span.addLink() calls it), while a collapse stage runs. */
export function markLinked(spanId: string): void {
  if (graces.length > 0) note(spanId);
}

/** Whether a span is pointed at: its context flagged, or its id propagated or linked to. */
export function isReferenced(ctx: SpanContext): boolean {
  return (ctx as { [REFERENCED]?: true })[REFERENCED] === true || referenced.has(ctx.spanId);
}
