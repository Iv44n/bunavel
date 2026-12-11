import { inject } from '@bunavel/core';
import type { InterceptorNext } from '@bunavel/core';
import {
  BadRequestException,
  ConflictException,
  PayloadTooLargeException,
  UnauthorizedException,
  UseInterceptors,
  type Context,
  type Interceptor,
} from '@bunavel/http';
import { WebhookVerificationError } from '../errors';
import type { IncomingWebhook } from '../interfaces/receiver.interface';
import { WebhookVerifier } from '../incoming/webhook-verifier.service';

const INCOMING = Symbol.for('bunavel:webhooks:incoming');

/** Base of `@VerifyWebhook()`: one subclass per decorator use, naming its receiver. */
export abstract class VerifyWebhookInterceptor implements Interceptor {
  private readonly verifier = inject(WebhookVerifier);
  abstract readonly receiver: string;

  async intercept(ctx: Context, next: InterceptorNext): Promise<unknown> {
    let webhook;

    try {
      webhook = await this.verifier.verifyRequest(this.receiver, ctx.req);
    } catch (error) {
      if (!(error instanceof WebhookVerificationError)) throw error;

      // The reason went to the verification-failed event; the sender learns nothing more.
      if (error.status === 413) throw new PayloadTooLargeException();

      if (error.status === 400) throw new BadRequestException('Invalid webhook payload');

      throw new UnauthorizedException('Webhook signature verification failed');
    }

    // Already processed: acknowledge without running the handler again.
    // Claiming also checks it wasn't processed, in one step (no gap between the two).
    const state = await webhook.claim();

    if (state === 'done') return new Response(null, { status: 200 });

    // Another copy is being handled right now: 409, so the sender retries later and then
    // gets the 200 (or, if that one failed, runs the handler itself).
    if (state === 'busy') throw new ConflictException('Webhook is already being processed');

    ctx.state.set(INCOMING, webhook);
    let result: unknown;

    try {
      result = await next();
    } catch (error) {
      await webhook.release();
      throw error;
    }

    // Only success marks it processed: an error status the handler returned or set leaves
    // the id unrecorded, so the sender's retry runs the handler again.
    const status = result instanceof Response ? result.status : ctx._status;

    if (status >= 400) await webhook.release();
    else await webhook.markProcessed();

    return result;
  }
}

/**
 * Verify the request against receiver `name` (module option `receivers`) before the handler
 * runs: the signature over the raw body, in constant time, the replay window, and JSON. A
 * failure answers a generic 401 (400 for a body that isn't JSON, 413 past `maxBodySize`);
 * the reason goes only to the `verification-failed` event. An id already processed answers
 * an empty 200 without running the handler. Otherwise the id is claimed first, so a second
 * copy arriving while the first is handled gets a 409 (the sender retries it later), and it
 * is recorded once the handler succeeds (or by `processInTransaction`). A handler that
 * throws or answers 4xx/5xx records nothing, so the sender's retry runs it again.
 *
 *   @Post('/webhooks/payments')
 *   @VerifyWebhook('payments')
 *   receive(ctx: Context) {
 *     const webhook = incomingWebhook<PaymentEvent>(ctx);
 *   }
 */
export function VerifyWebhook(name: string) {
  if (typeof name !== 'string' || name === '')
    throw new TypeError('@VerifyWebhook() needs a receiver name');

  const interceptor = class extends VerifyWebhookInterceptor {
    readonly receiver = name;
  };

  Object.defineProperty(interceptor, 'name', { value: `VerifyWebhook(${name})` });

  return UseInterceptors(interceptor);
}

/**
 * The verified webhook of a `@VerifyWebhook()` route: `{ id, timestamp, payload,
 * processInTransaction }`. Throws on a route without the decorator.
 */
export function incomingWebhook<P = unknown>(ctx: Pick<Context, 'state'>): IncomingWebhook<P> {
  const webhook = ctx.state.get(INCOMING) as IncomingWebhook<P> | undefined;

  if (!webhook)
    throw new Error('incomingWebhook(ctx) is only available on a @VerifyWebhook() route');

  return webhook;
}
