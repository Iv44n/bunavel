import type { HTMLBundle } from 'bun';
import { resolve } from 'node:path';
import type { BunHandler } from './compiler';

export interface HtmlOptions {
  /**
   * Only for a wildcard page (`'/*'`, `'/app/*'`): path prefixes whose unmatched GETs keep
   * the app's JSON 404 instead of getting the page. Default `['/api']`. Every controller's
   * prefix is reserved as well, whatever this says.
   */
  exclude?: string[];
}

/** @internal A useHtml() registration. */
export interface HtmlDef {
  /** The route key handed to Bun.serve: `'/'`, `'/dashboard'` or `'/app/*'`. */
  path: string;
  bundle: HTMLBundle;
  /** `'/app'` for `'/app/*'`, `''` for `'/*'`; undefined for an exact page. */
  base: string | undefined;
  /** Normalized exclude prefixes (wildcard pages only). */
  exclude: string[];
}

const PLAIN = /^\/[A-Za-z0-9\-._~/]*$/;

function plainPath(path: string): boolean {
  return PLAIN.test(path) && !path.includes('//') && !/\/\.{1,2}(\/|$)/.test(path);
}

/** True for the value of `import page from './page.html'` (at runtime or after `bun build`). */
export function isHtmlBundle(value: unknown): value is HTMLBundle {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { index?: unknown }).index === 'string'
  );
}

export function htmlDef(path: string, bundle: unknown, options: HtmlOptions = {}): HtmlDef {
  const where = `useHtml('${path}')`;
  if (!isHtmlBundle(bundle)) {
    throw new Error(
      `${where}: expected an HTML import (import page from './page.html'), got ${typeof bundle}`,
    );
  }
  const wildcard = path === '/*' || path.endsWith('/*');
  const literal = wildcard ? path.slice(0, -2) || '/' : path;
  // URL-safe ASCII only, like useStaticAssets(): Bun routes on the raw (encoded) path.
  // '//*' leaves '/' as the literal: a page path never has an empty segment.
  if (!plainPath(literal) || (literal !== '/' && literal.endsWith('/')) || path === '//*') {
    throw new Error(
      `${where}: use a literal path like '/' or '/dashboard', or end it in '/*' for a ` +
        "single-page app's client-side routes (no ':params', no other wildcards)",
    );
  }
  if (!wildcard && options.exclude !== undefined) {
    throw new Error(`${where}: 'exclude' only applies to a wildcard page like '/*'`);
  }
  const base = wildcard ? literal.replace(/\/+$/, '') : undefined;
  const exclude = (options.exclude ?? (wildcard ? ['/api'] : [])).map((p) => {
    if (!plainPath(p) || p === '/') {
      throw new Error(`${where}: exclude '${p}' must be a plain path prefix like '/api'`);
    }
    return p.replace(/\/+$/, '');
  });
  for (const p of exclude) {
    if (base !== undefined && base !== '' && (base === p || base.startsWith(`${p}/`))) {
      throw new Error(
        `${where} lies inside the excluded prefix '${p}': pass { exclude: [...] } without it`,
      );
    }
  }
  return { path, bundle, base, exclude };
}

/**
 * What app.handle() answers for an HTML page. Bun bundles HTML imports only inside
 * Bun.serve, so an in-process request can't get the page, except after an ahead-of-time
 * `bun build`: then the bundle lists its emitted files, and the HTML entry is read from
 * disk (relative to the working directory, as Bun.serve resolves it) with the manifest's
 * ETag and Content-Type. Otherwise the answer is a 501 that names the page, so tests can
 * still check that a path reaches it.
 */
export function htmlInProcess(def: HtmlDef): BunHandler {
  const { bundle } = def;
  const entry =
    bundle.files?.find((f) => f.loader === 'html' && f.path === bundle.index) ??
    bundle.files?.find((f) => f.loader === 'html');
  if (!entry) {
    return () =>
      new Response(
        `${def.path} is an HTML page (${bundle.index}). Bun bundles HTML imports only inside ` +
          'Bun.serve: request it from app.listen(), or from an ahead-of-time `bun build`.',
        {
          status: 501,
          headers: { 'content-type': 'text/plain;charset=utf-8', 'x-bunavel-html': def.path },
        },
      );
  }
  const { etag, 'content-type': type } = entry.headers;
  return (req) => {
    const headers = { etag, 'content-type': type };
    const match = req.headers.get('if-none-match');
    if (match !== null && match.split(',').some((t) => t.trim() === etag || t.trim() === '*')) {
      return new Response(null, { status: 304, headers });
    }
    return new Response(Bun.file(resolve(entry.path)), { headers });
  };
}
