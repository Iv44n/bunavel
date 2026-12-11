import { hostOf } from '../utils/host-of';
import { normalizeHost } from '../utils/normalize-host';
import { parseOrigin } from '../utils/parse-origin';
import { normalizeAllowedOrigin } from './decorators/web-socket-gateway.decorator';
import type { GatewayOptions } from './interfaces/gateway-options.interface';

/**
 * Compiles a gateway's Origin policy into a check. No Origin header (non-browser clients)
 * is always allowed: the check exists to stop browsers opening sockets on another site's behalf.
 */
export function originPolicy(
  policy: GatewayOptions['origin'],
  path: string,
  /** Names the policy's owner in the refusal warning. */
  owner = `@WebSocketGateway('${path}')`,
): ((req: Request) => boolean) | undefined {
  if (policy === '*') return undefined;

  if (policy === undefined || policy === 'same-host') {
    // Origin's host[:port] must equal the Host header; the scheme is ignored, since a proxy
    // terminating TLS forwards https origins over plain HTTP (Gorilla WebSocket's default).
    let warned = policy !== undefined;

    const deny = (origin: string, host: string | null) => {
      if (!warned) {
        warned = true;
        console.warn(
          `[bunavel] ${owner}: refused Origin ${origin} for Host ${host ?? '(none)'}. ` +
            'The default only allows pages on the same host; set { origin: [...] } to allow others',
        );
      }

      return false;
    };

    return (req) => {
      const origin = req.headers.get('origin');

      if (origin === null) return true;

      // No Host header (an in-process Request for app.handle()): use the URL's host.
      const host = req.headers.get('host') ?? hostOf(req.url);

      if (host === null) return deny(origin, host);

      try {
        const theirs = new URL(origin);

        if (theirs.origin === 'null') return deny(origin, host);

        const ours = new URL(`http://${normalizeHost(host)}`);

        if (ours.username || ours.password || ours.pathname !== '/' || ours.search) {
          return deny(origin, host);
        }

        // Same hostname, and the Origin's effective port (its scheme's default when
        // unspecified) equals the Host's; a Host without a port means a default port.
        const port = theirs.port || (theirs.protocol === 'https:' ? '443' : '80');
        const samePort = ours.port === '' ? theirs.port === '' : port === (ours.port || '80');

        return (theirs.hostname === ours.hostname && samePort) || deny(origin, host);
      } catch {
        return deny(origin, host);
      }
    };
  }

  if (policy === 'same-origin') {
    // Scheme, host and port must all match. Bun derives req.url from the Host header,
    // already lowercased and without a default port.
    return (req) => {
      const origin = req.headers.get('origin');

      if (origin === null) return true;

      const theirs = parseOrigin(origin);

      // Bun builds req.url from an unvalidated Host header, which may not parse: deny, don't 500.
      return theirs !== undefined && theirs === parseOrigin(req.url);
    };
  }

  if (typeof policy === 'function') {
    return (req) => {
      const origin = req.headers.get('origin');

      return origin === null || policy(origin, req) === true;
    };
  }

  // Re-validated here: the array may have been changed since decoration.
  const allowed = new Set(policy.map((o) => normalizeAllowedOrigin(o, path)));

  return (req) => {
    const origin = req.headers.get('origin');

    if (origin === null) return true;

    const theirs = parseOrigin(origin);

    return theirs !== undefined && allowed.has(theirs);
  };
}
