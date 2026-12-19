import { NO_BODY_STATUSES } from '../http-client.constants';
import type { ResponseType } from '../http-client.types';

/**
 * A response's body read as `type` asks. An empty body is `undefined` for `'auto'` and
 * `'json'`, as is any body of a HEAD request or a 204/205/304. Throws what the read throws
 * (a SyntaxError for bad JSON, the signal's reason when aborted mid-body).
 */
export async function readBody(
  response: Response,
  type: ResponseType,
  method: string,
): Promise<unknown> {
  if (type === 'stream') return response.body;

  if (type === 'bytes') return response.bytes();

  if (type === 'text') return response.text();

  if (method === 'HEAD' || NO_BODY_STATUSES.has(response.status)) {
    await response.body?.cancel().catch(() => {});

    return undefined;
  }

  const text = await response.text();
  const json = type === 'json' || (response.headers.get('content-type') ?? '').includes('json');

  if (!json) return text;

  return text === '' ? undefined : (JSON.parse(text) as unknown);
}
