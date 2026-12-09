import type { Context } from '../../context';

/** A content coding the compression middleware can produce. */
export type Encoding = 'zstd' | 'br' | 'gzip' | 'deflate';

/**
 * Compression levels by name: `'fast'` (the default for responses) costs little CPU per
 * request, `'balanced'` trades some for smaller bodies, `'small'` is for bodies compressed once
 * and cached (static files).
 */
export type CompressionQuality = 'fast' | 'balanced' | 'small';

/** Explicit levels per encoding: zstd 1-22, br 0-11, gzip and deflate 1-9. */
export type CompressionLevels = Partial<Record<Encoding, number>>;

export interface StaticCompressionOptions {
  /**
   * Serve `file.zst`, `file.br` or `file.gz` next to a requested file when the client accepts
   * that encoding (default true). They're looked up once per file version.
   */
  precompressed?: boolean;
  /**
   * Keep each file compressed with `quality` (default `'small'`) in memory (default true). The
   * first requests for a file get it compressed at the per-request levels while the 'small'
   * version is made in the background, off the JavaScript thread (two files at a time). False
   * compresses on every request, like any response.
   */
  cache?: boolean;
  /** Bytes the cache may hold (default 32 MiB); least recently used entries go first. */
  cacheSize?: number;
  /** Files larger than this are streamed through the compressor, never cached (default 4 MiB). */
  maxFileSize?: number;
  quality?: CompressionQuality | CompressionLevels;
}

export interface CompressionOptions {
  /**
   * Encodings to offer, most preferred first (default `['zstd', 'br', 'gzip']`). The client's
   * Accept-Encoding q-values decide first; this order breaks ties. Add `'deflate'` to offer it.
   */
  encodings?: Encoding[];
  /** Smallest body to compress, in bytes (default 1024). Smaller bodies are sent as they are. */
  threshold?: number;
  /**
   * Which responses to compress, by Content-Type. Leave out responses that mix a secret (a CSRF
   * token, session data) with input an attacker controls: over HTTPS, the compressed size
   * leaks the secret a byte at a time (BREACH). Per response, `skipCompression(ctx)` or
   * `Cache-Control: no-transform` does the same.
   *
   * Default: text, JSON, JavaScript, XML, SVG, WebAssembly, fonts that aren't already
   * compressed, and Server-Sent Events. A response without a Content-Type is never compressed.
   */
  filter?: (contentType: string, ctx: Context) => boolean;
  /** Levels for responses compressed per request (default `'fast'`). */
  quality?: CompressionQuality | CompressionLevels;
  /**
   * Compress Server-Sent Events (default true). Each event is flushed as soon as the stream
   * goes quiet, so events still arrive live.
   */
  sse?: boolean;
  /**
   * Static files from useStaticAssets() (default: compressed, see StaticCompressionOptions).
   * Compressing them means Bun can't serve them natively; `false` leaves them uncompressed
   * and native.
   */
  static?: boolean | StaticCompressionOptions;
  /**
   * Bodies up to this size are compressed on the JavaScript thread, in one call (default
   * 8 KiB). Larger ones go to Bun's worker threads: a little more CPU in all, but the
   * JavaScript thread, which serves every request, is free sooner (at 10 KB, zstd serves
   * about 25% more requests per second that way).
   */
  syncLimit?: number;
}
