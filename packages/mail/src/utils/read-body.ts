/** Reads a response body as JSON, or as `{ text }` when it isn't JSON. */
export async function readBody(res: Response): Promise<unknown> {
  const text = await res.text();

  if (text === '') return undefined;

  try {
    return JSON.parse(text);
  } catch {
    return { text: text.length > 1000 ? `${text.slice(0, 1000)}...` : text };
  }
}
