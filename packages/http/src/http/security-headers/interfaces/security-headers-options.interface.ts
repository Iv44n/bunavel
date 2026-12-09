/**
 * CSP directives by name (`'script-src'`, or camelCase `scriptSrc`). A value is a source list
 * (a string or an array), `true` for a directive without values (`upgrade-insecure-requests`),
 * or `false`/`null` to drop a default one.
 */
export type CspDirectives = Record<string, string | string[] | boolean | null>;

export interface ContentSecurityPolicyOptions {
  /** Directives over the defaults (or instead of them, with `useDefaults: false`). */
  directives?: CspDirectives;
  /** Start from the default policy (default true). */
  useDefaults?: boolean;
  /** Send `Content-Security-Policy-Report-Only` instead, to try a policy out (default false). */
  reportOnly?: boolean;
  /**
   * Directives that get the request's nonce once a handler asks for one with `cspNonce(ctx)`
   * (default `['script-src', 'style-src']`; camelCase names work too).
   */
  nonceDirectives?: string[];
}

export interface StrictTransportSecurityOptions {
  /** Seconds browsers keep to HTTPS (default 31536000, a year). */
  maxAge?: number;
  /** Subdomains too (default true). */
  includeSubDomains?: boolean;
  /** Ask to be preloaded into browsers (default false: hard to undo). */
  preload?: boolean;
}

/** Every header can be turned off with `false`, or given its own value. */
export interface SecurityHeadersOptions {
  contentSecurityPolicy?: false | ContentSecurityPolicyOptions;
  strictTransportSecurity?: false | StrictTransportSecurityOptions;
  /** `X-Content-Type-Options: nosniff` (default true). */
  xContentTypeOptions?: boolean;
  /** `X-Frame-Options` (default `'SAMEORIGIN'`); CSP's frame-ancestors follows it. */
  xFrameOptions?: false | 'DENY' | 'SAMEORIGIN';
  /** `Referrer-Policy` (default `'no-referrer'`); a list gives fallbacks for older browsers. */
  referrerPolicy?: false | string | string[];
  /** `Cross-Origin-Opener-Policy` (default `'same-origin'`). */
  crossOriginOpenerPolicy?: false | 'same-origin' | 'same-origin-allow-popups' | 'unsafe-none';
  /** `Cross-Origin-Resource-Policy` (default `'same-origin'`). */
  crossOriginResourcePolicy?: false | 'same-origin' | 'same-site' | 'cross-origin';
  /**
   * `Cross-Origin-Embedder-Policy` (default off: `'require-corp'` breaks cross-origin images
   * and scripts that don't opt in).
   */
  crossOriginEmbedderPolicy?: false | 'require-corp' | 'credentialless' | 'unsafe-none';
  /** `Origin-Agent-Cluster: ?1` (default true). */
  originAgentCluster?: boolean;
  /** `X-DNS-Prefetch-Control` (default `'off'`). */
  xDnsPrefetchControl?: false | 'on' | 'off';
  /** `X-Download-Options: noopen`, for old Internet Explorer (default true). */
  xDownloadOptions?: boolean;
  /** `X-Permitted-Cross-Domain-Policies` (default `'none'`). */
  xPermittedCrossDomainPolicies?: false | 'none' | 'master-only' | 'by-content-type' | 'all';
  /** `X-XSS-Protection: 0`, turning off the buggy XSS filter of old browsers (default true). */
  xXssProtection?: boolean;
  /** Remove `X-Powered-By` (set by a mounted app, for instance) (default true). */
  removePoweredBy?: boolean;
}
