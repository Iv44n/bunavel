import { NO_BODY_STATUSES } from '../http-client.constants';

/**
 * A non-2xx response's body, as `'auto'` reads it, except that a JSON body that doesn't parse
 * is kept as its text: an error page sent as `application/json` still says what went wrong.
 */
export async function readErrorBody(response: Response, method: string): Promise<unknown> {
  if (method === 'HEAD' || NO_BODY_STATUSES.has(response.status)) {
    await response.body?.cancel().catch(() => {});

    return undefined;
  }

  const text = await response.text();

  if (text === '') return undefined;

  if (!(response.headers.get('content-type') ?? '').includes('json')) return text;

  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}
