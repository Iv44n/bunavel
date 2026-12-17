import type { DocumentNode, GraphQLSchema, ValidationRule } from 'graphql';
import { GraphQLError, parse, specifiedRules, validate } from '../utils/peers';

export type Prepared =
  { ok: true; document: DocumentNode } | { ok: false; errors: readonly GraphQLError[] };

/** Longest query text kept in the cache: longer ones are parsed every time. */
export const MAX_CACHED_QUERY = 8 * 1024;

export interface DocumentCacheOptions {
  /** Documents to keep; 0 disables the cache. */
  size: number;
  /** Largest number of tokens parse() reads before giving up. */
  maxTokens: number;
}

/**
 * Parses and validates documents, keeping the last `size` valid ones by query text (a document
 * is valid or not regardless of variables), so a repeated query skips both steps. Memory stays
 * bounded: only valid documents of at most MAX_CACHED_QUERY characters are kept, so the cache
 * holds at most `size` × 8 KB of query text (plus its AST), whatever clients send.
 */
export class DocumentCache {
  private readonly entries = new Map<string, DocumentNode>();
  /** The most recently used query: hit again, it is already where a move would put it. */
  private newest: string | undefined;
  private readonly rules: readonly ValidationRule[];

  constructor(
    private readonly schema: GraphQLSchema,
    rules: readonly ValidationRule[],
    private readonly options: DocumentCacheOptions,
  ) {
    this.rules = [...specifiedRules, ...rules];
  }

  /** How many documents are cached (for tests and metrics). */
  get size(): number {
    return this.entries.size;
  }

  prepare(query: string): Prepared {
    const hit = this.entries.get(query);

    if (hit) {
      // Most recently used last: the oldest is evicted first.
      if (query !== this.newest) {
        this.entries.delete(query);
        this.entries.set(query, hit);
        this.newest = query;
      }

      return { ok: true, document: hit };
    }

    const prepared = this.compute(query);

    if (prepared.ok && this.options.size > 0 && query.length <= MAX_CACHED_QUERY) {
      if (this.entries.size >= this.options.size)
        this.entries.delete(this.entries.keys().next().value!);

      this.entries.set(query, prepared.document);
      this.newest = query;
    }

    return prepared;
  }

  private compute(query: string): Prepared {
    let document: DocumentNode;

    try {
      document = parse(query, { maxTokens: this.options.maxTokens });
    } catch (error) {
      if (error instanceof GraphQLError) return { ok: false, errors: [error] };

      throw error;
    }

    const errors = validate(this.schema, document, this.rules);

    return errors.length > 0 ? { ok: false, errors } : { ok: true, document };
  }
}
