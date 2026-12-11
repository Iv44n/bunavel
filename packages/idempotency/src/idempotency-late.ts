import { inject, Injectable } from '@bunavel/core';
import type { Context } from '@bunavel/http';
import { IdempotencyKeeper } from './idempotency-keeper';
import { IDEMPOTENCY_OPTIONS } from './idempotency.constants';
import { IdempotencyException } from './idempotency.exception';
import { IdempotencyStorage } from './stores/idempotency-storage';
import type { HeldClaim, Outcome } from './utils/request-state';

/**
 * What happens to a key whose handler outlived its response (an interceptor's timeout, a
 * disconnect, an outer timeout that answered first). Its result reached the client through no
 * interceptor or filter, so it is never replayed; but the work happened:
 *
 * - the key stays claimed (and renewed) while the handler runs, so a retry gets a 409 instead
 *   of running alongside it, for at most `maxHeldWork` (then renewal stops and the lock
 *   expires: `abandoned`);
 * - a handler that succeeded (or threw a client error worth keeping) completes the key as
 *   "finished, result unavailable": for the ttl, repeats get a fixed 409 problem saying so,
 *   rather than running the operation again;
 * - one that failed (a 5xx, an unhandled error, a retryable status) frees the key: the client's
 *   retry runs again, after the first run ended.
 */
@Injectable()
export class IdempotencyLate {
  private readonly options = inject(IDEMPOTENCY_OPTIONS);
  private readonly store = inject(IdempotencyStorage).store;
  private readonly keeper = inject(IdempotencyKeeper);

  /** Starts the maxHeldWork cap on a claim whose response went out (once). */
  arm(ctx: Context, claim: HeldClaim): void {
    if (claim.cap !== undefined || claim.abandoned) return;

    claim.cap = setTimeout(() => {
      claim.abandoned = true;
      this.keeper.settle(claim);
      this.keeper.event('abandoned', ctx, claim, {
        reason: `the handler is still running after ${this.options.maxHeldWork}ms; its lock expires after lockTimeout`,
      });
    }, this.options.maxHeldWork);
    claim.cap.unref?.();
  }

  /** Waits (within the cap) for the handler's own end, then settles the key from it. */
  async afterEnd(
    ctx: Context,
    claim: HeldClaim,
    work: Promise<Outcome | undefined>,
  ): Promise<void> {
    this.arm(ctx, claim);
    // No outcome to see (only the framework's held work): free the key once it ends.
    const outcome = await work;

    await this.finish(ctx, claim, outcome);
  }

  /** Settles a late claim from how its handler ended (undefined: unknown, so free it). */
  async finish(ctx: Context, claim: HeldClaim, outcome: Outcome | undefined): Promise<void> {
    clearTimeout(claim.cap);

    if (claim.abandoned) return;

    const succeeded = outcome !== undefined && (outcome.ok || this.keeper.storable(outcome.error));

    if (!succeeded) {
      await this.keeper.release(
        ctx,
        claim,
        0,
        'the handler failed after its response went out',
        undefined,
      );

      return;
    }

    const problem = new IdempotencyException('unavailable', this.options.docsUrl).toResponse();
    const headers: Array<[string, string]> = [...problem.headers];
    const body = new Uint8Array(await problem.arrayBuffer());

    this.keeper.settle(claim);

    try {
      const response = { status: problem.status, headers, body };
      const ok = await this.store.complete(claim.key, claim.token, response, claim.ttl);

      if (ok)
        this.keeper.event('stored', ctx, claim, {
          status: problem.status,
          reason: 'completed after its response was abandoned: the result is unavailable',
        });
      else
        this.keeper.event('lost', ctx, claim, {
          reason: 'the claim expired before the handler ended',
        });
    } catch (error) {
      this.keeper.event('store-failed', ctx, claim, { reason: 'storing failed', error });
    }
  }
}
