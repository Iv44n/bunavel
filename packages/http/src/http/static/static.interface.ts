export interface StaticAssetsOptions {
  /** URL prefix to serve under (default `'/'`: any GET no route claims). */
  prefix?: string;
  /**
   * Let Bun serve the files itself (default `true`). At listen(), each file found under
   * `dir` (up to 1024, dotfiles and symlinks skipped) becomes a native Bun.serve route, so
   * Bun answers it (conditional requests and Range included) without running JavaScript,
   * with the same headers as the JavaScript path. While the server runs, changes on disk
   * rebuild those routes about 50 ms after the watcher reports them (rate-limited under
   * constant churn, with a 30 s check as a backstop). A directory whose watcher can't start
   * is served from JavaScript, with a warning. It applies per file, only where no middleware
   * would run on the file's URL (see `middleware`), and never shadows a route. Symlinks and
   * files past the limits are served from JavaScript.
   *
   * Use `false` for a directory that untrusted parties can write to. Native serving checks
   * the disk in the background, not per request: between a change and the rebuild (about
   * 50 ms with a working watcher; up to a second, from a check every second, when its event
   * is lost), Bun follows the old route's path, which a swapped-in symlink could redirect.
   * The JavaScript path checks every request.
   */
  native?: boolean;
  /**
   * Whether middleware runs on these files (default `true`, as on any route). `false` skips
   * catch-all middleware for this directory (`app.use()` and modules' `forRoutes('*')`: CORS,
   * request ids, logging), so its files can be served natively anyway. Module middleware
   * aimed at specific paths still applies: a file it covers is served as without the option.
   * For a root directory, the other files are tried before the 404's middleware.
   */
  middleware?: boolean;
}

/** @internal A useStaticAssets() registration. */
export interface StaticDef {
  /** Route key: `'/static/*'`; undefined for the root prefix (served from the 404 handler). */
  key: string | undefined;
  prefix: string;
  dir: string;
  /** Native serving requested (StaticAssetsOptions.native), never for embedded files. */
  native: boolean;
  /** Middleware runs on these files (StaticAssetsOptions.middleware). */
  middleware: boolean;
}
