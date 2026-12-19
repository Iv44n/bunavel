/** `HttpCacheOptions` with the defaults applied. */
export interface ResolvedHttpCacheOptions {
  header: string | false;
  /** Lowercase names of the headers stored. */
  headers: ReadonlySet<string>;
  maxBodySize: number;
  ttl: number;
  timeout: number;
}
