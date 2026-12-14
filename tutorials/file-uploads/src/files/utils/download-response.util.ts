import type { FileRecord } from '../interfaces/stored-file.interface';

/**
 * A download of a stored file. `attachment` and `nosniff` make the browser save it rather than
 * render it, so an uploaded HTML or SVG file can't run as a page of this site. The name goes in
 * `filename*` (RFC 5987, any language) with an ASCII-only `filename` fallback.
 */
export function downloadResponse(file: FileRecord, body: ReadableStream<Uint8Array>): Response {
  const ascii = file.name.replace(/[^\x20-\x7e]|["\\]/g, '_');

  return new Response(body, {
    headers: {
      'content-type': file.type,
      'content-length': String(file.size),
      'content-disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, no-store',
    },
  });
}
