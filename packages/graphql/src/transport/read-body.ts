import { HttpException, type Context } from '@bunavel/http';

const decoder = new TextDecoder();
const tooLarge = (limit: number) =>
  new HttpException(413, `The request body exceeds ${limit} bytes`);

/**
 * The JSON body, read with a byte limit: a declared Content-Length over it is refused before
 * reading, and a chunked body is cut off once it passes the limit. A body middleware already
 * read through `ctx.readBody()` is reused once its declared length passes the check; a chunked
 * body middleware read was bounded by the middleware's own limit, not this one.
 */
export async function readJsonBody(http: Context, limit: number): Promise<unknown> {
  const req = http.req;
  const length = req.headers.get('content-length');
  const declared = Number(length);

  if (Number.isFinite(declared) && declared > limit) throw tooLarge(limit);

  if (http.bodyCached) return http.readBody();

  // Mounts read through a clone when middleware may also read the body.
  const source = http._cloneBody ? req.clone() : req;

  // A declared length within the limit: read natively, in one go. On a socket Bun reads no
  // more than it, but a request built in process (app.handle(), an adapter) may carry more
  // than it declares, so the length read is checked too. Chunked bodies and ones of unknown
  // length are read as a stream, cut off at the limit.
  if (length !== null && declared > 0 && !req.headers.has('transfer-encoding')) {
    let bytes: Uint8Array;

    try {
      bytes = await source.bytes();
    } catch (error) {
      throw new HttpException(400, 'Malformed request body', { cause: error });
    }

    if (bytes.byteLength > limit) throw tooLarge(limit);

    return parse(bytes);
  }

  const stream = source.body;

  if (!stream) throw new HttpException(400, 'Missing request body');

  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = stream.getReader();

  try {
    for (;;) {
      const { done, value } = await reader.read();

      if (done) break;

      size += value.byteLength;

      if (size > limit) {
        void reader.cancel().catch(() => {});
        throw tooLarge(limit);
      }

      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof HttpException) throw error;

    throw new HttpException(400, 'Malformed request body', { cause: error });
  }

  return parse(Buffer.concat(chunks));
}

function parse(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(decoder.decode(bytes));
  } catch (error) {
    throw new HttpException(400, 'Malformed request body', { cause: error });
  }
}
