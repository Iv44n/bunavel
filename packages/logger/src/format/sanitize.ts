import type { LogLimits } from '../interfaces/logger-module-options.interface';
import { serializeError } from './serialize-error';
import type { PathNode, Redactor } from './redactor';
import { isBinary, put, summarizeBinary, truncate } from './values';

export interface SanitizeConfig {
  limits: LogLimits;
  redactor: Redactor | undefined;
  /** By key: built-in `err`, `req`, `res` plus the app's. */
  serializers: Record<string, (value: unknown) => unknown>;
}

/**
 * Turns any value into one JSON.stringify and Bun.inspect handle safely: circular references,
 * BigInt, Errors (causes, AggregateError), binary data, Maps and Sets, getters that throw,
 * huge strings and deep or wide structures, with configured paths and secret keys censored.
 */
/** Keys every line writes itself, which fields can't take (they become `_name`). */
const RESERVED = new Set([
  'time',
  'level',
  'msg',
  'context',
  'err',
  'requestId',
  'traceId',
  'spanId',
]);

export class Sanitizer {
  private readonly rootNodes: PathNode[] | undefined;
  /**
   * The objects being sanitized, for cycles: one array reused by every line (pushes and pops
   * pair up), so a line of primitive fields allocates none.
   */
  private readonly stack: unknown[] = [];

  constructor(readonly config: SanitizeConfig) {
    const root = config.redactor?.root;

    this.rootNodes = root && root.children.size > 0 ? [root] : undefined;
  }

  /** Copies `src`'s fields into `out`, sanitized (top-level keys). */
  fields(src: Readonly<Record<string, unknown>>, out: Record<string, unknown>): void {
    // A serializer or toJSON that logs through this logger: that line gets a stack of its
    // own, so what the outer line is in the middle of isn't seen as a cycle.
    const stack = this.stack.length === 0 ? this.stack : [];

    for (const key in src) {
      if (!Object.hasOwn(src, key)) continue;

      let value: unknown;

      try {
        value = src[key];
      } catch (error) {
        value = `[Unreadable: ${(error as Error)?.message ?? String(error)}]`;
      }

      if (value === undefined) continue;

      // The line's own keys (time, level, msg, context, err, requestId, traceId, spanId) stay
      // the line's: a field or binding of that name is written with a leading underscore.
      put(
        out,
        RESERVED.has(key) ? `_${key}` : key,
        this.field(key, value, this.rootNodes, 0, stack),
      );
    }
  }

  /** The error passed to a log call, serialized. */
  error(err: unknown): unknown {
    return serializeError(err, this, []);
  }

  /** One keyed value: censored, run through its serializer, then sanitized. */
  field(
    key: string,
    value: unknown,
    nodes: readonly PathNode[] | undefined,
    depth: number,
    stack: unknown[],
  ): unknown {
    const redactor = this.config.redactor;
    const next = redactor?.step(nodes, key);

    if (redactor?.hides(key, next)) return redactor.censor;

    // Own keys only: `__proto__` or `constructor` must not find Object.prototype's.
    const serializers = this.config.serializers;
    const serializer = Object.hasOwn(serializers, key) ? serializers[key] : undefined;

    if (serializer) {
      try {
        value = serializer(value);
      } catch (error) {
        return `[Serializer failed: ${(error as Error)?.message ?? String(error)}]`;
      }
    }

    return this.value(value, next, depth, stack);
  }

  value(
    value: unknown,
    nodes: readonly PathNode[] | undefined,
    depth: number,
    stack: unknown[],
  ): unknown {
    switch (typeof value) {
      case 'string': {
        // Cut, with credentials stripped (a DSN, `password=...`, a token in a query).
        const max = this.config.limits.maxStringLength;

        return this.config.redactor ? this.config.redactor.cut(value, max) : truncate(value, max);
      }

      case 'number':
        return Number.isFinite(value) ? value : String(value);
      case 'boolean':
        return value;
      case 'bigint':
        return value.toString();
      case 'undefined':
        return null;
      case 'symbol':
        return value.toString();
      case 'function':
        return `[Function ${value.name || 'anonymous'}]`;
    }

    if (value === null) return null;

    const obj = value as object;

    if (stack.includes(obj)) return '[Circular]';

    if (obj instanceof Error) return serializeError(obj, this, stack);

    if (obj instanceof Date) return Number.isNaN(obj.getTime()) ? null : obj.toISOString();

    if (isBinary(obj)) return summarizeBinary(obj);

    const limits = this.config.limits;

    if (depth >= limits.maxDepth) return Array.isArray(obj) ? '[Array]' : '[Object]';

    stack.push(obj);

    try {
      if (Array.isArray(obj) || obj instanceof Set) return this.list(obj, nodes, depth, stack);

      if (obj instanceof Map) return this.record(obj.entries(), nodes, depth, stack);

      if (obj instanceof Headers) return this.record(obj.entries(), nodes, depth, stack);

      const toJSON = (obj as { toJSON?: unknown }).toJSON;

      if (typeof toJSON === 'function') {
        const json: unknown = toJSON.call(obj);

        if (json !== obj) return this.value(json, nodes, depth, stack);
      }

      return this.record(entriesOf(obj), nodes, depth, stack);
    } catch (error) {
      return `[Unserializable: ${(error as Error)?.message ?? String(error)}]`;
    } finally {
      stack.pop();
    }
  }

  private list(
    items: Iterable<unknown>,
    nodes: readonly PathNode[] | undefined,
    depth: number,
    stack: unknown[],
  ): unknown[] {
    const max = this.config.limits.maxArrayLength;
    const out: unknown[] = [];
    let n = 0;
    const size = Array.isArray(items) ? items.length : (items as Set<unknown>).size;

    for (const item of items) {
      if (n++ >= max) {
        out.push(`… ${size - max} more`);
        break;
      }

      // Array items are reached by index: `items.0.password`, or `items.*.password`.
      out.push(this.field(String(n - 1), item, nodes, depth + 1, stack));
    }

    return out;
  }

  private record(
    entries: Iterable<[unknown, unknown]>,
    nodes: readonly PathNode[] | undefined,
    depth: number,
    stack: unknown[],
  ): Record<string, unknown> {
    const max = this.config.limits.maxKeys;
    const out: Record<string, unknown> = {};
    let n = 0;
    let more = 0;

    for (const [k, v] of entries) {
      if (v === undefined) continue;

      if (n >= max) {
        more++;
        continue;
      }

      n++;
      const key = typeof k === 'string' ? k : String(k);

      put(out, key, this.field(key, v, nodes, depth + 1, stack));
    }

    if (more > 0) out['…'] = `${more} more keys`;

    return out;
  }
}

/** Own enumerable entries, a throwing getter read as a note instead of failing the line. */
function* entriesOf(obj: object): Generator<[string, unknown]> {
  for (const key of Object.keys(obj)) {
    let value: unknown;

    try {
      value = (obj as Record<string, unknown>)[key];
    } catch (error) {
      value = `[Unreadable: ${(error as Error)?.message ?? String(error)}]`;
    }

    yield [key, value];
  }
}
