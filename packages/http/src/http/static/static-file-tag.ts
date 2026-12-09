/** The file behind a static-file response from useStaticAssets()'s JavaScript path. @internal */
export interface StaticFileInfo {
  file: string;
  size: number;
  mtimeMs: number;
}

/**
 * Static-file responses, tagged with their file while some middleware asked for it (the
 * compression middleware looks for precompressed siblings), so apps without one pay nothing.
 * @internal
 */
export const staticFiles = {
  on: false,
  of: new WeakMap<Response, StaticFileInfo>(),
};
