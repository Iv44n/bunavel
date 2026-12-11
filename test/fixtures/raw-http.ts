/**
 * Raw HTTP over TCP, for requests fetch() would normalize ('..', backslashes, a missing Host).
 *
 * The server must listen on 127.0.0.1 (`listenLocal(app)` from ./listen.ts). A default
 * listen binds `*:<port>`, and another process may hold `127.0.0.1:<port>` on the same port: a
 * connection to 127.0.0.1 then reaches that process, not the test's server (seen as an empty
 * reply, so a NaN status, or another app's 404). A 127.0.0.1 bind can't share the port.
 */
import type { Socket } from 'bun';
import { LOOPBACK } from './listen';

export { LOOPBACK };

/** Where a raw request goes: a server listening on 127.0.0.1 (Bun's `Server` fits). */
export interface RawTarget {
  readonly hostname?: string;
  readonly port?: number;
}

export interface RawResponse {
  /** Every byte received, decoded as UTF-8. */
  raw: string;
  status: number;
  /** The status line, e.g. 'HTTP/1.1 200 OK'. */
  statusLine: string;
  /** Header names lower-cased; a repeated header keeps its last value. */
  headers: Record<string, string>;
  /** The body, de-chunked when Transfer-Encoding is chunked. */
  body: string;
  /** Whether the server closed the connection (always true with `untilClose`). */
  closed: boolean;
}

export interface RawOptions {
  /** Fail after this many ms without a complete response (default 3000: under bun's 5s test timeout, so the diagnostic shows). */
  timeout?: number;
  /**
   * Resolve only once the server closes the connection, not as soon as the response is
   * complete: for tests that check the server hangs up.
   */
  untilClose?: boolean;
}

/**
 * Sends `request` as written and resolves with the parsed response: once it is complete (its
 * Content-Length, the chunked terminator, or the server closing the connection) or, with
 * `untilClose`, once the server closes the connection. Rejects with what arrived so far on a
 * timeout, a connection error, or a connection closed before a full response.
 */
export function rawRequest(
  target: RawTarget,
  request: string | Uint8Array,
  options: RawOptions = {},
): Promise<RawResponse> {
  const { hostname, port } = target;

  if (hostname !== LOOPBACK || port === undefined) {
    throw new Error(
      `rawRequest needs a server listening on ${LOOPBACK} (got ${hostname}:${port}); ` +
        `listen with listenLocal(app) (test/fixtures/listen.ts)`,
    );
  }

  const timeout = options.timeout ?? 3000;
  const out = typeof request === 'string' ? new TextEncoder().encode(request) : request;
  const chunks: Uint8Array[] = [];
  let pending = out;
  let socket: Socket<undefined> | undefined;

  return new Promise<RawResponse>((resolve, reject) => {
    let settled = false;

    /** Settles once: with the response if one is complete, else with `error` or what's missing. */
    const finish = (error: Error | undefined, closed: boolean) => {
      if (settled) return;

      let parsed: RawResponse | undefined;

      try {
        parsed = error && !closed ? undefined : parse(concat(chunks), closed);
      } catch (e) {
        error = e as Error;
      }

      if (!parsed && !error && !closed) return; // incomplete: keep reading

      settled = true;
      clearTimeout(timer);

      if (parsed) {
        if (!closed) socket?.end();

        return resolve(parsed);
      }

      socket?.terminate();
      reject(
        error ?? new Error(`No complete HTTP response before the connection closed: ${received()}`),
      );
    };

    const received = () => JSON.stringify(new TextDecoder().decode(concat(chunks)).slice(0, 500));
    const timer = setTimeout(
      () =>
        finish(
          new Error(
            `No ${options.untilClose ? 'connection close' : 'complete response'} within ${timeout}ms; received ${received()}`,
          ),
          false,
        ),
      timeout,
    );

    // Bun's socket.write() doesn't buffer: it returns how much it took, the rest goes on drain.
    const flush = (s: Socket<undefined>) => {
      while (pending.byteLength > 0) {
        const n = s.write(pending);

        if (n <= 0) return;

        pending = pending.subarray(n);
      }
    };

    Bun.connect({
      hostname,
      port,
      socket: {
        open(s) {
          socket = s;

          // Already settled (timed out while connecting): don't send, just let go.
          if (settled) return void s.terminate();

          flush(s);
        },
        drain: flush,
        data(_s, data) {
          chunks.push(new Uint8Array(data));

          if (!options.untilClose) finish(undefined, false);
        },
        // The server half-closed: everything it will send has arrived.
        end: () => finish(undefined, true),
        close: (_s, error) => finish(error, true),
        error: (_s, error) => finish(error, false),
        connectError: (_s, error) => finish(error, false),
      },
    }).catch((error: unknown) =>
      finish(error instanceof Error ? error : new Error(String(error)), false),
    );
  });
}

/** The status of a raw request (see rawRequest). */
export async function rawStatus(
  target: RawTarget,
  request: string | Uint8Array,
  options?: RawOptions,
): Promise<number> {
  return (await rawRequest(target, request, options)).status;
}

/** A GET request line for `target`, as written, with `Connection: close`. */
export const rawGet = (path: string, host = 'localhost') =>
  `GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`;

function concat(chunks: Uint8Array[]): Uint8Array {
  if (chunks.length === 1) return chunks[0]!;

  const all = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let at = 0;

  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }

  chunks.splice(0, chunks.length, all);

  return all;
}

const CRLF2 = new TextEncoder().encode('\r\n\r\n');

function indexOf(bytes: Uint8Array, needle: Uint8Array, from = 0): number {
  outer: for (let i = from; i <= bytes.byteLength - needle.byteLength; i++) {
    for (let j = 0; j < needle.byteLength; j++) if (bytes[i + j] !== needle[j]) continue outer;

    return i;
  }

  return -1;
}

/**
 * The response in `bytes`, or undefined while it is incomplete. `closed`: no more will come, so
 * a body without framing ends here, while a short Content-Length or chunked body stays
 * incomplete (and rawRequest rejects it as truncated).
 */
function parse(bytes: Uint8Array, closed: boolean): RawResponse | undefined {
  const headEnd = indexOf(bytes, CRLF2);

  if (headEnd === -1) return undefined;

  // An interim 1xx head (100 Continue, 103 Early Hints) precedes the real response: skip it.
  const interim = /^HTTP\/1\.[01] 1(?!01)\d\d/.test(
    new TextDecoder().decode(bytes.subarray(0, 12)),
  );

  if (interim) return parse(bytes.subarray(headEnd + 4), closed);

  const decoder = new TextDecoder();
  const [statusLine = '', ...lines] = decoder.decode(bytes.subarray(0, headEnd)).split('\r\n');
  const match = /^HTTP\/1\.[01] (\d{3})/.exec(statusLine);

  if (!match) throw new Error(`Not an HTTP response: ${JSON.stringify(statusLine)}`);

  const headers: Record<string, string> = {};

  for (const line of lines) {
    const colon = line.indexOf(':');

    if (colon > 0)
      headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
  }

  const rest = bytes.subarray(headEnd + 4);
  const status = Number(match[1]);
  const result = (body: Uint8Array): RawResponse => ({
    raw: decoder.decode(bytes),
    status,
    statusLine,
    headers,
    body: decoder.decode(body),
    closed,
  });

  // No body: 101, 204, 304. Not HEAD, which this helper's callers don't send: a HEAD response's
  // Content-Length followed by a close would count as a truncated body here.
  if (status < 200 || status === 204 || status === 304) return result(new Uint8Array());

  if (headers['transfer-encoding']?.toLowerCase().includes('chunked')) {
    const body = dechunk(rest);

    return body ? result(body) : undefined;
  }

  const length = headers['content-length'];

  if (length !== undefined) {
    const n = Number(length);

    return rest.byteLength >= n ? result(rest.subarray(0, n)) : undefined;
  }

  // Neither: the body runs until the server closes the connection.
  return closed ? result(rest) : undefined;
}

/** The de-chunked body, or undefined until the terminating zero-length chunk has arrived. */
function dechunk(bytes: Uint8Array): Uint8Array | undefined {
  const parts: Uint8Array[] = [];
  const decoder = new TextDecoder();
  let at = 0;

  for (;;) {
    const lineEnd = indexOf(bytes, CRLF2.subarray(0, 2), at);

    if (lineEnd === -1) return undefined;

    const size = parseInt(decoder.decode(bytes.subarray(at, lineEnd)), 16);

    if (Number.isNaN(size)) throw new Error('Malformed chunked body');

    at = lineEnd + 2;

    if (size === 0) return concat(parts.length ? parts : [new Uint8Array()]);

    if (bytes.byteLength < at + size + 2) return undefined;

    parts.push(bytes.subarray(at, at + size));
    at += size + 2;
  }
}
