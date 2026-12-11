import { WebhookVerificationError } from '../errors';

/**
 * The request body's exact bytes, at most `max` of them (more is `body-too-large`). Reads a
 * clone, so the request's own body stays readable for validation and the handler.
 */
export async function readRawBody(req: Request, max: number): Promise<Uint8Array> {
  const declared = Number(req.headers.get('content-length') ?? Number.NaN);

  if (Number.isFinite(declared) && declared > max)
    throw new WebhookVerificationError(
      'body-too-large',
      `content-length ${declared} is over ${max} bytes`,
    );

  if (req.bodyUsed)
    throw new TypeError(
      '@VerifyWebhook: the request body was already read (by middleware reading ctx.req?); the signature needs the raw bytes',
    );

  const stream = req.clone().body;

  if (!stream) return new Uint8Array(0);

  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();

      if (done) break;

      size += value.byteLength;

      if (size > max)
        throw new WebhookVerificationError('body-too-large', `the body is over ${max} bytes`);

      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  }

  const out = new Uint8Array(size);
  let offset = 0;

  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }

  return out;
}
