export interface StaticAssetsOptions {
  /** URL prefix to serve under (default `'/'`: any GET no route claims). */
  prefix?: string;
}

/** @internal A useStaticAssets() registration. */
export interface StaticDef {
  /** Route key: `'/static/*'`; undefined for the root prefix (served from the 404 handler). */
  key: string | undefined;
  prefix: string;
  dir: string;
}
