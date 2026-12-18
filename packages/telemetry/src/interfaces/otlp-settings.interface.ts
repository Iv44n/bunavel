/** OTLP/HTTP body encodings. */
export type OtlpProtocol = 'http/json' | 'http/protobuf';

/** OTLP/HTTP request body compression: `'none'` (the default) or `'gzip'`. */
export type OtlpCompression = 'gzip' | 'none';

/** One signal's OTLP/HTTP settings, with options, OTEL_* variables and defaults applied. */
export interface OtlpExportSettings {
  url: string;
  headers: Record<string, string>;
  protocol: OtlpProtocol;
  /** ms one export request may take. */
  timeoutMs: number;
  /** `'gzip'`: the body is gzipped and sent with `Content-Encoding: gzip`. Default `'none'`. */
  compression?: OtlpCompression;
}
