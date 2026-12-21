/**
 * A response body parsed by its content type: JSON, else text. A 204 or 205 is undefined. An
 * empty body is '' when it is typed as text (a handler that returned '') and undefined otherwise
 * (nothing was returned).
 */
export async function readBody(response: Response): Promise<unknown> {
  // No content, whatever the headers say.
  if (response.status === 204 || response.status === 205) return undefined;

  const text = await response.text();
  const type = response.headers.get('content-type') ?? '';

  if (text === '') return /^text\//i.test(type) ? '' : undefined;

  if (!/[/+]json\b/i.test(type)) return text;

  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
