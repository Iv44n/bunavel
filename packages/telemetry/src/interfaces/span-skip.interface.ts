import type { AttributeValue, Attributes } from '@bunavel/core/internal';
import type { SpanContext } from './span-context.interface';
import type { SpanKind } from './span-data.interface';

/** What a skip rule sees of a span as it starts. */
export interface SpanStartInfo {
  readonly name: string;
  readonly kind: SpanKind;
  /**
   * The attributes the span starts with: `http.request.method` and `http.route` on a request,
   * `url.full` on a fetch, `messaging.*` on a message, whatever was passed to `trace.startSpan()`.
   */
  readonly attributes: Readonly<Attributes>;
  /** The parent's context; undefined for the root of a trace. */
  readonly parent: SpanContext | undefined;
}

/**
 * Matches a span by what it starts with. Every field given must match; a string matches exactly,
 * a RegExp is tested.
 */
export interface SpanSkipMatcher {
  /** The span's name (`GET /users/:id`, `process orders`). */
  name?: string | RegExp;
  /** `http.route`: the route template, or a mount's path (`/health/live`). */
  route?: string | RegExp;
  /** `http.request.method`, case-insensitive: one or a list. */
  method?: string | readonly string[];
  /**
   * The span kind(s). Default: any, except that a matcher with `route` or `method` matches
   * SERVER and CONSUMER spans only (incoming calls, not a fetch with the same method).
   */
  kind?: SpanKind | readonly SpanKind[];
  /** Attribute values: equal to the value given, or (strings) matching the RegExp. */
  attributes?: Record<string, AttributeValue | RegExp>;
}

/** A matcher, or a predicate of your own: `true` skips the span. */
export type SpanSkipRule = SpanSkipMatcher | ((span: SpanStartInfo) => boolean);

/** Decides, as a span starts, whether it (and everything under it) is skipped. */
export type SkipPredicate = (span: SpanStartInfo) => boolean;
