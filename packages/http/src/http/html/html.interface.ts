import type { HTMLBundle } from 'bun';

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
