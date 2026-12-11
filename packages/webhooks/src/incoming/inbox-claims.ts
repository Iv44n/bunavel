import type { SQL } from 'bun';
import type { OutboxInbox, OutboxStore } from '@bunavel/outbox';

/** What claiming an incoming id found. */
export type ClaimState =
  | { state: 'claimed'; token: number }
  /** Another delivery of the id holds a live claim. */
  | { state: 'busy' }
  /** The id was already processed. */
  | { state: 'done' };

const changed = (r: { affectedRows?: number | null; count?: number | null }): number =>
  Number(r.affectedRows ?? r.count ?? 0);

/**
 * In-flight claims on incoming webhook ids, kept in the outbox inbox table under the consumer
 * `<consumer>:claim`. Its `processed_at` holds the claim's token: the claiming instance's
 * clock in ms when it claimed or last renewed, so the token both fences the owner (release and
 * renew touch only a row with their token) and dates the claim (one older than
 * `claimTimeout` was left by a crashed process and may be taken over; compare instances'
 * clocks with that in mind).
 *
 * Claiming checks "processed" after inserting the claim, while a finishing handler records
 * "processed" before deleting its claim, so one of them always sees the other: a copy either
 * finds the id processed or finds the claim, never neither.
 */
export class InboxClaims {
  constructor(
    private readonly inbox: OutboxInbox,
    private readonly store: OutboxStore,
  ) {}

  static consumer(consumer: string): string {
    return `${consumer}:claim`;
  }

  async claim(consumer: string, id: string, staleMs: number): Promise<ClaimState> {
    const name = InboxClaims.consumer(consumer);
    const token = Date.now();
    const fresh = await this.store.exec(async (sql) => {
      await sql`
        delete from ${this.table(sql)}
         where consumer = ${name} and message_id = ${id} and processed_at <= ${token - staleMs}`;

      return this.store.dialect.insertInbox(sql, this.store.names, name, id, sql`${token}`);
    });
    let done: boolean;

    try {
      done = await this.inbox.has(consumer, id);
    } catch (error) {
      if (fresh) await this.release(consumer, id, [token]).catch(() => {});

      throw error;
    }

    if (fresh && done) await this.release(consumer, id, [token]);

    if (done) return { state: 'done' };

    return fresh ? { state: 'claimed', token } : { state: 'busy' };
  }

  /**
   * Move a live claim to token `next`. `owned` lists the tokens it may hold now (more than one
   * when an earlier renew's reply was lost). Resolves the token it holds afterwards, or
   * undefined when another delivery took it over. When the update fails or changes nothing,
   * the row is read back: an update that committed with its reply lost still counts.
   */
  async renew(
    consumer: string,
    id: string,
    owned: readonly number[],
    next: number,
  ): Promise<number | undefined> {
    const name = InboxClaims.consumer(consumer);
    let failure: unknown;

    try {
      const n = await this.store.exec(async (sql) =>
        changed(
          await sql`
            update ${this.table(sql)} set processed_at = ${next}
             where consumer = ${name} and message_id = ${id} and processed_at in ${sql([...owned])}`,
        ),
      );

      if (n > 0) return next;
    } catch (error) {
      failure = error;
    }

    const current = await this.store.exec(async (sql) => {
      const [row] = await sql<Array<{ t: unknown }>>`
        select processed_at as t from ${this.table(sql)}
         where consumer = ${name} and message_id = ${id}`;

      return row === undefined ? undefined : Number(row.t);
    });

    if (current === next) return next;

    if (current !== undefined && owned.includes(current)) {
      if (failure !== undefined) throw failure; // still ours; try again next time

      return current;
    }

    return undefined;
  }

  /** Delete the claim if it is still this owner's (its token is one of `owned`). */
  async release(consumer: string, id: string, owned: readonly number[]): Promise<void> {
    const name = InboxClaims.consumer(consumer);

    await this.store.exec(async (sql) => {
      await sql`
        delete from ${this.table(sql)}
         where consumer = ${name} and message_id = ${id} and processed_at in ${sql([...owned])}`;
    });
  }

  private table(sql: SQL) {
    return sql(this.store.names.inbox);
  }
}

/**
 * A claim held while a handler runs: renewed every `timeout / 3` (an unref'd timer, so it
 * never keeps the process alive) so a long handler keeps it, for at most `maxHold`. After
 * that it stops renewing and the claim expires `timeout` later, so a hung handler can't pin
 * its id (answered 409) forever. Released once, after any renew in flight; release never
 * throws: a failure is logged and the claim simply expires.
 */
export class HeldClaim {
  private timer: ReturnType<typeof setInterval> | undefined;
  private owned: number[];
  private renewing: Promise<void> | undefined;
  private released = false;
  private readonly until: number;

  constructor(
    private readonly claims: InboxClaims,
    private readonly consumer: string,
    private readonly id: string,
    token: number,
    timeout: number,
    maxHold: number,
    private readonly warn: (message: string, error?: unknown) => void,
  ) {
    this.owned = [token];
    this.until = Date.now() + maxHold;
    this.timer = setInterval(
      () => {
        this.renewing ??= this.renew().finally(() => {
          this.renewing = undefined;
        });
      },
      Math.max(1, Math.floor(timeout / 3)),
    );
    this.timer.unref?.();
  }

  private async renew(): Promise<void> {
    if (Date.now() >= this.until) {
      this.stop();
      this.warn(
        `incoming webhook ${this.id} is still being handled after maxProcessing; its claim is left to expire`,
      );

      return;
    }

    const next = Math.max(Date.now(), ...this.owned.map((t) => t + 1));

    try {
      const held = await this.claims.renew(this.consumer, this.id, this.owned, next);

      if (held !== undefined) this.owned = [held];
      else {
        this.stop();
        this.warn(
          `the claim on incoming webhook ${this.id} was lost (taken over after claimTimeout)`,
        );
      }
    } catch (error) {
      // The update may have landed with its reply lost: both tokens may be ours now.
      this.owned = [...new Set([...this.owned, next])];
      this.warn(`renewing the claim on incoming webhook ${this.id} failed`, error);
    }
  }

  private stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  async release(): Promise<void> {
    if (this.released) return;

    this.released = true;
    this.stop();
    await this.renewing;

    try {
      await this.claims.release(this.consumer, this.id, this.owned);
    } catch (error) {
      this.warn(`releasing the claim on incoming webhook ${this.id} failed; it expires`, error);
    }
  }
}
