import { PayloadTooLargeException } from '../exceptions/http-exceptions';
import { parseSize } from './parse-size';
import type { FilesSpec, Size } from './upload.interface';

/** Room for text fields and multipart framing in a body limit derived from file rules. */
const FIELDS_ALLOWANCE = 1024 * 1024;
/** Each file part's boundary and headers (Content-Disposition with a long file name, Content-Type). */
const PART_OVERHEAD = 512;

/**
 * The body limit a route gets from its options: `maxBodySize` when given; otherwise, when every
 * file rule bounds its size (and count), the most those files can add up to plus 1 MiB for
 * fields and framing (plus 512 bytes of part headers per file). Undefined leaves only the server's `maxRequestBodySize`.
 */
export function routeBodyLimit(options: {
  files?: FilesSpec;
  maxBodySize?: Size;
}): number | undefined {
  if (options.maxBodySize !== undefined) return parseSize(options.maxBodySize, 'maxBodySize');

  const rules = options.files ? Object.values(options.files) : [];

  if (rules.length === 0) return undefined;

  let total = FIELDS_ALLOWANCE;

  for (const rule of rules) {
    if (rule.maxSize === undefined || rule.maxCount === undefined) return undefined;

    total += (rule.maxSize + PART_OVERHEAD) * rule.maxCount;
  }

  return total;
}

/** Something whose body can be parsed: the request itself, or a Response over its capped bytes. */
export type BodySource = Pick<Request, 'json' | 'text' | 'formData'>;

/** Throws 413 when the declared Content-Length is over `limit`. */
export function checkContentLength(req: Request, limit: number): void {
  const length = req.headers.get('content-length');

  if (length !== null && Number(length) > limit) throw tooLarge(limit);
}

/**
 * The request, with its body capped at `limit` bytes: a larger Content-Length answers 413 before
 * anything is read; a body without one (chunked) is read up to the limit and refused past it.
 * Bun itself already refuses anything over the server's `maxRequestBodySize`.
 */
export function limitBody(req: Request, limit: number): BodySource | Promise<BodySource> {
  if (req.headers.has('content-length')) {
    checkContentLength(req, limit);

    return req;
  }

  if (req.body === null) return req;

  // A Response, not a Request: req.url may be relative (Bun keeps an empty or invalid Host).
  const type = req.headers.get('content-type');

  return readCapped(req.body, limit).then(
    (body) => new Response(body, type === null ? undefined : { headers: { 'content-type': type } }),
  );
}

async function readCapped(stream: ReadableStream<Uint8Array>, limit: number): Promise<Blob> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = stream.getReader();

  for (;;) {
    const { done, value } = await reader.read();

    if (done) return new Blob(chunks);

    size += value.byteLength;

    if (size > limit) {
      void reader.cancel().catch(() => {});
      throw tooLarge(limit);
    }

    chunks.push(value);
  }
}

const tooLarge = (limit: number) =>
  new PayloadTooLargeException({ message: `Request body is larger than ${limit} bytes`, limit });
