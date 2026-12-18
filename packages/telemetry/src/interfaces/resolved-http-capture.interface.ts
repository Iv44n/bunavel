import type { HttpCaptureOptions } from './http-capture-options.interface';

/** `tracing.capture` validated. */
export interface ResolvedHttpCapture {
  /** Lowercased request header names to capture. */
  requestHeaders: readonly string[];
  /** Lowercased response header names to capture. */
  responseHeaders: readonly string[];
  /** The listed names whose values are always `[redacted]`, decided at boot. */
  secretHeaders: ReadonlySet<string>;
  onRequest: HttpCaptureOptions['onRequest'];
  onResponse: HttpCaptureOptions['onResponse'];
}
