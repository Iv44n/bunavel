import { HttpException, type Context } from '@bunavel/http';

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
  const declared = Number(req.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) throw tooLarge(limit);
  if (http.bodyCached) return http.readBody();
  // Mounts read through a clone when middleware may also read the body.
  const source = http._cloneBody ? req.clone() : req;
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
  try {
    return JSON.parse(new TextDecoder().decode(Buffer.concat(chunks)));
  } catch (error) {
    throw new HttpException(400, 'Malformed request body', { cause: error });
  }
}
