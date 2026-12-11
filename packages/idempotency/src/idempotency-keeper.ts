import { inject, Injectable } from '@bunavel/core';
import { HttpException, ValidationException, type Context } from '@bunavel/http';
import { IDEMPOTENCY_OPTIONS } from './idempotency.constants';
import type { IdempotencyEventType } from './interfaces/event.interface';
import type { StoredResponse } from './interfaces/store.interface';
import { IdempotencyStorage } from './stores/idempotency-storage';
import { emit } from './utils/emit';
import { readWhole } from './utils/read-whole';
import type { HeldClaim } from './utils/request-state';

/** The longest a release may hold up a response, in ms. */
const RELEASE_WAIT = 2000;

/**
 * Stores or releases a claimed key, renews it while its handler runs, and reports what
 * happened. Shared by the interceptor (for a handler that ended after its response went out)
 * and the middleware (for the response the client got).
 */
@Injectable()
export class IdempotencyKeeper {
  private readonly options = inject(IDEMPOTENCY_OPTIONS);
  private readonly store = inject(IdempotencyStorage).store;

  /** Why a response with this status can't be stored, or undefined when it can. */
  refusal(status: number): string | undefined {
    if (status >= 500 || status === 499) return 'failed';

    if (this.options.retryableStatuses.has(status)) return 'retryable status';

    if (status >= 400 && !this.options.storeClientErrors) return 'client error';

    return undefined;
  }

  /**
   * A thrown client error (a 422 for a business rule) is an answer worth replaying; a failed
   * validation is the client's to fix (the draft: correct the request, then retry with the
   * same key), and anything else is a failure a retry may get past.
   */
  storable(error: unknown): boolean {
    return (
      error instanceof HttpException &&
      error.status >= 400 &&
      error.status < 500 &&
      !(error instanceof ValidationException) &&
      this.refusal(error.status) === undefined
    );
  }

  /** Claims whose handlers are running, renewed together by one timer. */
  private readonly held = new Map<HeldClaim, Context>();
  private timer: ReturnType<typeof setInterval> | undefined;

  /**
   * Renews the claim every third of the lock while its handler runs. One timer serves every
   * held claim (started with the first, stopped with the last), not one per request.
   */
  renew(ctx: Context, claim: HeldClaim): void {
    this.held.set(claim, ctx);

    if (this.timer !== undefined) return;

    this.timer = setInterval(() => this.renewAll(), this.options.lockTimeout / 3);
    this.timer.unref?.();
  }

  /** Stops renewing the claim (it is being stored or released). */
  settle(claim: HeldClaim): void {
    if (!this.held.delete(claim) || this.held.size > 0) return;

    clearInterval(this.timer);
    this.timer = undefined;
  }

  private renewAll(): void {
    const lockMs = this.options.lockTimeout;

    for (const [claim, ctx] of this.held) {
      this.store.renew(claim.key, claim.token, lockMs).then(
        (ok) => {
          if (ok || !this.held.has(claim)) return;

          this.settle(claim);
          this.event('lost', ctx, claim, {
            reason: 'the claim expired or was taken over while its handler ran',
          });
        },
        (error: unknown) =>
          this.event('renew-failed', ctx, claim, { reason: 'renewing failed', error }),
      );
    }
  }

  async onApplicationShutdown(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /**
   * Stores `res` (status, selected headers, the body as it is) and returns it again with its
   * body read. A body Bun can't hand over at once (a stream), or a large one, is sent as it is
   * and the key released.
   */
  async keep(ctx: Context, claim: HeldClaim, res: Response): Promise<Response> {
    this.settle(claim);
    const refused = this.refusal(res.status);

    if (refused) return this.release(ctx, claim, res.status, refused, res);

    if ((res.headers.get('content-type') ?? '').startsWith('text/event-stream'))
      return this.release(ctx, claim, res.status, 'stream', res);

    let read: Awaited<ReturnType<typeof readWhole>>;

    try {
      read = await readWhole(res, this.options.maxBodySize);
    } catch (error) {
      await this.release(ctx, claim, res.status, 'reading the body failed', res);
      throw error;
    }

    if (!read.whole)
      return this.release(ctx, claim, res.status, 'stream or over maxBodySize', read.response);

    const headers: Array<[string, string]> = [];

    for (const [name, value] of res.headers) {
      // A body the handler encoded itself (a proxied response) keeps its encoding.
      const encoded = name === 'content-encoding' && value !== 'identity';

      if (encoded || this.options.headers.has(name)) headers.push([name, value]);
    }

    const stored: StoredResponse = {
      status: res.status,
      statusText: res.statusText,
      headers,
      body: read.bytes,
    };

    try {
      const ok = await this.store.complete(claim.key, claim.token, stored, claim.ttl);

      if (ok) this.event('stored', ctx, claim, { status: res.status });
      else
        this.event('lost', ctx, claim, {
          status: res.status,
          reason: 'the claim was lost before the response was stored (lockTimeout too short?)',
        });
    } catch (error) {
      this.event('store-failed', ctx, claim, {
        status: res.status,
        reason: 'storing failed',
        error,
      });
      await this.store.release(claim.key, claim.token).catch(() => {});
    }

    return new Response(read.bytes.byteLength === 0 && res.body === null ? null : read.bytes, {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    });
  }

  async release<R>(
    ctx: Context,
    claim: HeldClaim,
    status: number,
    reason: string,
    res: R,
  ): Promise<R> {
    this.settle(claim);
    // Awaited, so a retry right after this response finds the key free; bounded, so a store
    // that doesn't answer can't hold the response (the claim expires after lockTimeout).
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = Math.min(this.options.lockTimeout, RELEASE_WAIT);

    try {
      await Promise.race([
        this.store.release(claim.key, claim.token),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`the store did not answer within ${limit}ms`)),
            limit,
          );
        }),
      ]);
      this.event('released', ctx, claim, { status, reason });
    } catch (error) {
      // The claim expires after lockTimeout anyway.
      this.event('store-failed', ctx, claim, { status, reason: 'releasing failed', error });
    }

    clearTimeout(timer);

    return res;
  }

  event(
    type: IdempotencyEventType,
    ctx: Context,
    claim: Pick<HeldClaim, 'clientKey' | 'scope'>,
    extra: { status?: number; reason?: string; error?: unknown } = {},
  ): void {
    emit(this.options.onEvent, type, () => ({
      key: claim.clientKey,
      scope: claim.scope,
      method: ctx.req.method,
      route: ctx.route.path,
      requestId: ctx.requestId,
      ...extra,
    }));
  }
}
