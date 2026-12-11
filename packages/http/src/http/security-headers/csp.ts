import type { Context } from '../context';
import type { RequestContext } from '../interfaces/ctx.interface';
import type {
  ContentSecurityPolicyOptions,
  CspDirectives,
} from './interfaces/security-headers-options.interface';

/** A strict policy that still lets a typical server-rendered page work. */
const DEFAULTS: CspDirectives = {
  'default-src': "'self'",
  'base-uri': "'self'",
  'font-src': ["'self'", 'https:', 'data:'],
  'form-action': "'self'",
  'frame-ancestors': "'self'",
  'img-src': ["'self'", 'data:'],
  'object-src': "'none'",
  'script-src': "'self'",
  'script-src-attr': "'none'",
  'style-src': ["'self'", 'https:', "'unsafe-inline'"],
  'upgrade-insecure-requests': true,
};

/** Each request's nonce, by its Context. */
const nonces = new WeakMap<object, string>();

/**
 * The request's CSP nonce, made on first use: put it on inline scripts and styles
 * (`<script nonce="${cspNonce(ctx)}">`). With `useSecurityHeaders()`, the response's
 * Content-Security-Policy then allows it in script-src and style-src. Requests that never ask
 * get the fixed policy, at no cost.
 */
export function cspNonce(ctx: RequestContext): string {
  let nonce = nonces.get(ctx);

  if (nonce === undefined) {
    const bytes = crypto.getRandomValues(new Uint8Array(18));

    nonces.set(ctx, (nonce = Buffer.from(bytes).toString('base64')));
  }

  return nonce;
}

/** The nonce cspNonce() made for this request, if any. @internal */
export const nonceOf = (ctx: Context): string | undefined => nonces.get(ctx);

const kebab = (name: string) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** A compiled policy: the header value, and how to add a nonce to it. @internal */
export interface CompiledCsp {
  header: string;
  value: string;
  withNonce(nonce: string): string;
}

/** Throws at boot on a malformed directive. @internal */
export function compileCsp(
  options: ContentSecurityPolicyOptions,
  frameAncestors: string | undefined,
): CompiledCsp {
  const merged = new Map<string, string[] | true>();

  const put = (directives: CspDirectives) => {
    for (const [rawName, raw] of Object.entries(directives)) {
      const name = kebab(rawName);

      if (!/^[a-z-]+$/.test(name))
        throw new Error(`securityHeaders(): bad CSP directive '${rawName}'`);

      if (raw === false || raw === null) merged.delete(name);
      else if (raw === true) merged.set(name, true);
      else {
        const values = (Array.isArray(raw) ? raw : raw.split(/\s+/)).filter((v) => v !== '');

        for (const v of values) {
          // oxlint-disable-next-line no-control-regex
          if (/[;,\x00-\x1f\x7f]/.test(v))
            throw new Error(
              `securityHeaders(): CSP value '${v}' in ${name} can't contain ; , or control characters`,
            );
        }

        merged.set(name, values);
      }
    }
  };

  if (options.useDefaults !== false) {
    put(DEFAULTS);

    if (frameAncestors !== undefined) put({ 'frame-ancestors': frameAncestors });
  }

  put(options.directives ?? {});

  const render = (policy: Map<string, string[] | true>, nonce?: string) => {
    const parts: string[] = [];

    for (const [name, values] of policy) {
      if (values === true) parts.push(name);
      else {
        const list =
          nonce !== undefined && nonced.has(name) ? [...values, `'nonce-${nonce}'`] : values;

        parts.push(list.length > 0 ? `${name} ${list.join(' ')}` : name);
      }
    }

    return parts.join('; ');
  };

  const nonced = new Set((options.nonceDirectives ?? ['script-src', 'style-src']).map(kebab));
  // With a nonce, a directive left out (which falls back to default-src) starts from
  // default-src, so the nonce adds to what that allows rather than replacing it.
  const withFallbacks = new Map(merged);
  const base = merged.get('default-src');

  for (const d of nonced) {
    if (!withFallbacks.has(d) && base !== undefined && base !== true)
      withFallbacks.set(d, [...base]);
  }

  // Rendered once around a placeholder; each request's nonce is joined in.
  const template = render(withFallbacks, PLACEHOLDER).split(`'nonce-${PLACEHOLDER}'`);

  return {
    header: options.reportOnly ? 'content-security-policy-report-only' : 'content-security-policy',
    value: render(merged),
    withNonce: (nonce) => template.join(`'nonce-${nonce}'`),
  };
}

/** Can't occur in a policy: values with control characters are refused. */
const PLACEHOLDER = '\u0000';
