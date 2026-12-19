import { JwksError } from '../jwt.error';

/**
 * A response body of at most `maxBytes`, read chunk by chunk so an oversized (or endless) one
 * is cut off rather than buffered. Counts the decoded bytes: fetch decompresses by default.
 * Read through a reader and cancelled explicitly: Bun documents that `reader.cancel()` cancels
 * the source, but not what leaving a `for await` loop early does to the stream.
 * @internal
 */
export async function readLimitedBody(response: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length') ?? Number.NaN);
  const tooLarge = () => new JwksError(`the key set is larger than ${maxBytes} bytes`);

  if (declared > maxBytes) {
    await response.body?.cancel();

    throw tooLarge();
  }

  if (!response.body) return new Uint8Array(0);

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  for (;;) {
    const { done, value } = await reader.read();

    if (done) break;

    total += value.byteLength;

    if (total > maxBytes) {
      await reader.cancel();

      throw tooLarge();
    }

    chunks.push(value);
  }

  return Buffer.concat(chunks);
}
