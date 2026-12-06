import type { ConnectHandlerOptions } from 'inngest/connect';

/**
 * The SDK's `connect()` options, without `apps` (the module passes its client and every
 * collected function), plus `shutdownTimeout` and `failOnError`.
 */
export interface InngestConnectOptions extends Omit<ConnectHandlerOptions, 'apps'> {
  /**
   * Max ms `app.close()` waits for in-flight steps to finish before shutdown goes on
   * without them. Default 30_000. A number >= 0; above 2^31-1 ms (`Infinity` included) it
   * waits as long as they take.
   */
  shutdownTimeout?: number;
  /**
   * Make bootstrap (`app.init()` / `app.listen()`) wait for the first connection and fail if
   * the SDK gives up (a missing signing key in cloud mode, a worker thread that can't start,
   * a gateway reply it can't read). Default `false`: bootstrap doesn't wait, and such an
   * error is logged and rejects `InngestRegistry.connected()`. The SDK retries network and
   * auth failures forever, so with `true` bootstrap waits as long as Inngest is unreachable.
   */
  failOnError?: boolean;
}
