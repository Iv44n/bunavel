import { dns } from 'bun';
import { InvalidWebhookEndpointError, WebhookDestinationBlockedError } from '../errors';
import type {
  WebhookRequest,
  WebhookResponse,
  WebhookSendOptions,
  WebhookTransport,
} from '../interfaces/transport.interface';
import { parseIp } from '../security/ip';
import { bareHost, UrlPolicy, type UrlPolicyOptions } from '../security/url-policy';

/** Resolves a hostname to every address it has. Default: `Bun.dns.lookup`. */
export type WebhookLookup = (hostname: string) => Promise<ReadonlyArray<{ address: string }>>;

export interface HttpWebhookTransportOptions extends UrlPolicyOptions {
  lookup?: WebhookLookup;
  /** Extra CA certificates (PEM) to trust, e.g. a private CA in tests. */
  ca?: string | readonly string[];
}

const defaultLookup: WebhookLookup = (hostname) => dns.lookup(hostname, {});

/**
 * The default transport: `fetch()` with the SSRF policy applied at connect time.
 *
 * Before every attempt the host is resolved, and every address it resolves to must pass the
 * policy (one blocked address blocks the send, since the client could pick it). The request
 * then goes to that checked IP itself: the URL carries the IP, `Host` and the TLS
 * `serverName` carry the hostname (so SNI and certificate checks still use the name), and
 * nothing resolves the name again, so a DNS answer that changes between check and connect
 * (rebinding) can't redirect it. Proxies from the environment are bypassed, redirects are
 * never followed (a 3xx is a failed attempt), and at most `maxResponseSize` bytes of the
 * response are read.
 */
export class HttpWebhookTransport implements WebhookTransport {
  private readonly policy: UrlPolicy;
  private readonly lookup: WebhookLookup;

  constructor(private readonly options: HttpWebhookTransportOptions) {
    this.policy = new UrlPolicy(options);
    this.lookup = options.lookup ?? defaultLookup;
  }

  async send(request: WebhookRequest, options: WebhookSendOptions): Promise<WebhookResponse> {
    const url = this.checkUrl(request.url);
    const host = bareHost(url);
    const address = await this.resolve(host, options.signal);

    options.signal.throwIfAborted();
    const target = new URL(url.href);

    target.hostname = address.includes(':') ? `[${address}]` : address;
    const response = await fetch(target, {
      method: 'POST',
      headers: { ...request.headers, host: url.host },
      body: request.body,
      redirect: 'manual',
      proxy: false,
      // A fresh connection per attempt: a pooled one may have been opened (and its certificate
      // checked) for another hostname on the same IP.
      keepalive: false,
      signal: options.signal,
      tls:
        url.protocol === 'https:'
          ? {
              serverName: parseIp(host) ? undefined : host,
              ca: this.options.ca as string | string[] | undefined,
            }
          : undefined,
    });
    const body = await readBounded(response, options.maxResponseSize);

    return { status: response.status, headers: response.headers, body };
  }

  private checkUrl(href: string): URL {
    try {
      return new URL(this.policy.check(href));
    } catch (error) {
      if (error instanceof InvalidWebhookEndpointError)
        throw new WebhookDestinationBlockedError(error.message, undefined);

      throw error;
    }
  }

  /** One checked address of `host`: the first it resolves to, once all of them pass. */
  private async resolve(host: string, signal: AbortSignal): Promise<string> {
    const literal = parseIp(host);
    const addresses = literal
      ? [host]
      : (await untilAborted(this.lookup(host), signal)).map((a) => a.address);

    if (addresses.length === 0) throw new Error(`${host} resolved to no address`);

    for (const address of addresses) {
      const verdict = this.policy.addresses.check(address);

      if (!verdict.allowed)
        throw new WebhookDestinationBlockedError(
          `${literal ? host : `${host} resolves to`} a blocked address (${verdict.reason})`,
          address,
        );
    }

    return addresses[0]!;
  }
}

/** `promise`, or the signal's reason as soon as it aborts (a slow DNS answer counts toward the timeout). */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);

    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

/** Read at most `max` bytes of the body as UTF-8, then stop reading (the rest is dropped). */
export async function readBounded(response: Response, max: number): Promise<string> {
  const stream = response.body;

  if (!stream || max <= 0) {
    await stream?.cancel().catch(() => {});

    return '';
  }

  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;

  try {
    while (size < max) {
      const { done, value } = await reader.read();

      if (done) break;

      const take = value.subarray(0, max - size);

      chunks.push(take);
      size += take.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }

  const out = new Uint8Array(size);
  let offset = 0;

  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }

  // A cut may split a multi-byte character: the replacement character marks it.
  return new TextDecoder().decode(out);
}
