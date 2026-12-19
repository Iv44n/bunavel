import type { TLSOptions } from 'bun';

export interface ListenOptions {
  /** Default: Bun's own default, $BUN_PORT, then $PORT, then $NODE_PORT, otherwise 3000. */
  port?: number;
  /**
   * Default: all interfaces (`'*'`, dual-stack). On macOS that bind can share its port with
   * another process's bind on 127.0.0.1 or [::1], and a client connecting to that loopback
   * address (or to `localhost`) then reaches the other process. For a local or test server,
   * pass `hostname: '127.0.0.1'`, which can't share its port that way.
   */
  hostname?: string;
  /**
   * Lets several processes share a port (one per core) on Linux. Default false, except in a
   * `Bunavel.cluster()` worker, where it's true. Off otherwise: on macOS it lets a second server
   * silently bind a port that's already in use.
   */
  reusePort?: boolean;
  /**
   * Seconds before Bun closes an idle connection, including a request whose handler hasn't
   * written anything yet. Bun's default is 10; max 255; 0 disables. For one long request
   * (SSE, a slow report) call `ctx.server.timeout(ctx.req, 0)` instead.
   */
  idleTimeout?: number;
  /**
   * Bun's development mode, for HTML pages (useHtml()): `true` re-bundles a page on each
   * request with source maps and hot module reloading; `{ hmr: false }` turns HMR off;
   * `{ console: true }` also echoes the browser's console to the terminal. `false` bundles
   * each page once, minified, on its first request. Default: on unless
   * `NODE_ENV=production`, as with bunavel's other development defaults (Bun's own default,
   * since 1.5, is on only under `--hot` or `--watch`). bunavel's own error responses are the
   * same either way.
   */
  development?: Bun.Serve.Development;
  /**
   * Largest request body Bun accepts on any route, in bytes (Bun's default is 128 MB). Bun
   * answers 413 before a handler runs. Routes can lower it with `maxBodySize`, not raise it.
   */
  maxRequestBodySize?: number;
  /**
   * Serve HTTPS (and wss://) with Bun's built-in TLS. Passed to `Bun.serve({ tls })` as is:
   * `key`/`cert` are the PEM *contents* (string, Buffer, `Bun.file()`, or arrays of those),
   * plus `passphrase`, `ca`, `requestCert` (mTLS), `ciphers`... An array of entries, each
   * with a `serverName`, serves several certificates by SNI. Every entry needs both a key and
   * a cert: Bun would otherwise fall back to plain HTTP without a word.
   */
  tls?: TLSOptions | TLSOptions[] | null | false;
}

/**
 * Bun.serve silently serves plain HTTP when `tls` has no key or cert (an unset env var, an
 * empty array), and accepts a key without a cert, then fails every handshake. Refuse both.
 */
export function checkTls(tls: ListenOptions['tls']): TLSOptions | TLSOptions[] | undefined {
  // Like Bun: no TLS. Lets `tls: useTls && {...}` work.
  if (tls === undefined || tls === null || tls === false) return undefined;

  const entries = Array.isArray(tls) ? tls : [tls];

  if (entries.length === 0) throw new Error('listen({ tls }): the tls array is empty');

  const empty = (v: unknown) =>
    v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);

  entries.forEach((entry, i) => {
    const at = Array.isArray(tls) ? `tls[${i}]` : 'tls';

    // Typed as an object, but a JS caller can pass anything.
    if (typeof entry !== 'object' || entry === null)
      throw new Error(`listen({ tls }): ${at} must be an object`);

    // Bun's deprecated path options. Refused rather than half-supported: `key: Bun.file(path)`
    // does the same, and an unknown spelling would otherwise surface as "key is missing".
    for (const [old, field] of [
      ['keyFile', 'key'],
      ['certFile', 'cert'],
      ['caFile', 'ca'],
    ] as const) {
      if (entry[old] !== undefined) {
        throw new Error(
          `listen({ tls }): ${at}.${old} is not supported (deprecated in Bun). Use ${field}: Bun.file(path)`,
        );
      }
    }

    for (const field of ['key', 'cert'] as const) {
      const value: unknown = entry[field];

      if (empty(value)) {
        throw new Error(
          `listen({ tls }): ${at}.${field} is missing (an unset environment variable?). Pass the PEM contents: a string, Buffer or Bun.file(path)`,
        );
      }

      // A string is PEM contents; one without a PEM header is almost always a file path.
      for (const v of Array.isArray(value) ? value : [value]) {
        if (typeof v === 'string' && !v.includes('-----BEGIN')) {
          throw new Error(
            // The value itself stays out of the message: it might be key material.
            `listen({ tls }): ${at}.${field} is a string without a PEM header (-----BEGIN ...). For a file path, pass Bun.file(path)`,
          );
        }
      }
    }
  });

  return tls;
}
