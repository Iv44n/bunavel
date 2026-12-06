import type { InngestFunction, RegisterOptions } from 'inngest';
import type { InngestClientOptions } from './inngest-client-options.interface';
import type { InngestConnectOptions } from './inngest-connect-options.interface';

export interface InngestModuleOptions extends InngestClientOptions {
  /**
   * How Inngest reaches the functions. `'serve'` (default): Inngest calls the app over
   * HTTP at `path`. `'connect'`: after bootstrap the app opens an outbound WebSocket to
   * Inngest (`inngest/connect`) and runs steps over it; nothing is mounted unless `path`
   * is set as well.
   */
  mode?: 'serve' | 'connect';
  /**
   * Options for `mode: 'connect'`, passed to the SDK's `connect()` (`instanceId`,
   * `maxWorkerConcurrency`, `gatewayUrl`, `isolateExecution`...), plus `shutdownTimeout`
   * for draining in-flight steps on `app.close()`.
   */
  connect?: InngestConnectOptions;
  /**
   * Where the SDK's serve handler is mounted (GET introspection, POST runs, PUT sync).
   * Default `'/api/inngest'`, or `null` with `mode: 'connect'`. `null` mounts nothing (an
   * app that only sends events, or a Connect worker).
   */
  path?: string | null;
  /**
   * Functions made with `inngest.createFunction(...)`, served alongside the
   * `@InngestFunction` methods. Create them on a client with the same `id`.
   */
  functions?: readonly InngestFunction.Any[];
  /**
   * Options for the SDK's `serve()`. Set `serveOrigin` (e.g. `'https://api.example.com'`) in
   * production, so the URL Inngest is given comes from config rather than the request's
   * Host header, with the right scheme behind a TLS proxy. `enableUnauthedSync` is false
   * unless set here or `INNGEST_ENABLE_UNAUTHED_SYNC` is `true` or `1` (the SDK defaults it to true).
   */
  serve?: RegisterOptions;
  /**
   * The app's `listen({ idleTimeout })` in seconds (default 10, Bun's default). Runs lift the
   * idle timeout while a step executes, then set it back to this on the keep-alive socket.
   */
  idleTimeout?: number;
}
