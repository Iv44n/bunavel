import type { Attributes } from '@bunavel/core/internal';

/** A transaction being queued (after MULTI): where a SELECT in it sits, and what it selects. */
interface Queued {
  /** Commands queued so far. */
  slots: number;
  /** The last SELECT queued: its database and its place in EXEC's replies. */
  select?: { index: string; slot: number };
}

/**
 * A connection's `db.namespace`, kept on its span attributes as SELECT changes it. Bun's client
 * goes back to the database of its last successful SELECT when it reconnects (after `close()`
 * and `connect()` too), and forgets it at RESET: so does this.
 */
export class RedisNamespace {
  private multi: Queued | undefined;
  /** The database a new connection is on: the last SELECT's, else the URL's. */
  private selected: Attributes[string];

  constructor(
    /** The attributes every command's span starts from; `db.namespace` is updated here. */
    readonly attributes: Attributes,
    /** The database the URL selects. */
    private readonly initial: Attributes[string] = attributes['db.namespace'],
  ) {
    this.selected = initial;
  }

  /** A new or dropped connection: on the selected database, in no transaction. */
  reset(): void {
    this.attributes['db.namespace'] = this.selected;
    this.multi = undefined;
  }

  private select(index: string): void {
    this.attributes['db.namespace'] = this.selected = index;
  }

  /**
   * Follows `command` (upper case; `index` is a SELECT's database) as it is sent, `out` its
   * reply. A SELECT takes effect once it succeeds; inside MULTI it is only queued, so it takes
   * effect when EXEC's reply for it succeeds, and DISCARD drops it. RESET leaves any
   * transaction and returns to database 0, and a reconnect after it to the URL's. The caller
   * gets the same outcome (a rejection stays theirs to handle).
   *
   * Until a SELECT's reply comes, commands keep the old namespace: one pipelined right after
   * a SELECT nobody awaited yet is recorded on the database it left.
   */
  track(command: string, index: unknown, out: unknown): unknown {
    switch (command) {
      case 'MULTI':
        // A nested MULTI is refused and leaves the transaction as it is.
        this.multi ??= { slots: 0 };

        return out;
      case 'DISCARD':
        this.multi = undefined;

        return out;
      case 'EXEC':
        return this.exec(out);
      case 'RESET':
        // Run at once, even inside MULTI: the transaction is gone, the database is 0.
        this.multi = undefined;

        return Promise.resolve(out).then((value) => {
          this.attributes['db.namespace'] = '0';
          this.selected = this.initial;

          return value;
        });
      case 'WATCH':
        // Refused inside MULTI, not queued: no reply of EXEC's is its.
        return out;
    }

    if (this.multi) {
      if (command === 'SELECT' && index !== undefined)
        this.multi.select = { index: String(index), slot: this.multi.slots };

      this.multi.slots++;

      return out;
    }

    if (command !== 'SELECT' || index === undefined) return out;

    return Promise.resolve(out).then((value) => {
      this.select(String(index));

      return value;
    });
  }

  /** EXEC: a queued SELECT applies if its reply is no error (none if the transaction aborted). */
  private exec(out: unknown): unknown {
    const select = this.multi?.select;

    this.multi = undefined;

    if (!select) return out;

    return Promise.resolve(out).then((replies) => {
      if (Array.isArray(replies) && !(replies[select.slot] instanceof Error))
        this.select(select.index);

      return replies;
    });
  }
}
