import type { FileRecord } from '../interfaces/stored-file.interface';

/**
 * `attachment`, so the browser saves the file rather than rendering it. The name goes in
 * `filename*` (RFC 5987, any language) with an ASCII-only `filename` fallback, so the header is
 * plain ASCII and a crafted name can't add parameters.
 */
export function attachment(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_');

  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/**
 * A download of a stored file. `attachment` and `nosniff` make the browser save it rather than
 * render it, so an uploaded HTML or SVG file can't run as a page of this site.
 */
export function downloadResponse(file: FileRecord, body: ReadableStream<Uint8Array>): Response {
  return new Response(body, {
    headers: {
      'content-type': file.type,
      'content-length': String(file.size),
      'content-disposition': attachment(file.name),
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, no-store',
    },
  });
}
