export interface FallbackOptions {
  /** Which errors the fallback answers. Default: all but client errors (4xx other than 408/429). */
  handleIf?: (error: unknown) => boolean;
}
