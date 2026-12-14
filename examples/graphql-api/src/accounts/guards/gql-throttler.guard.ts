import { Injectable, type Context } from 'bunavel';
import { GqlExecutionContext } from 'bunavel/graphql';
import { ThrottlerGuard, clientIp } from 'bunavel/throttler';

/**
 * ThrottlerGuard for resolvers: counts each call against the client's IP, read from the
 * operation's HTTP request (with the module's `trustProxy`), and each field separately.
 */
@Injectable()
export class GqlThrottlerGuard extends ThrottlerGuard {
  protected override getTracker(ctx: Context): string {
    const http = ctx instanceof GqlExecutionContext ? ctx.http : ctx;

    // No address at all (a test calling app.handle()): one shared bucket rather than no limit.
    return clientIp(http, this.options) ?? 'unknown';
  }
}
