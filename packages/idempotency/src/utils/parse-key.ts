/** Longest key accepted, in characters. */
export const MAX_KEY_LENGTH = 255;

/**
 * The key in an Idempotency-Key header, or undefined when it isn't one. The draft makes it a
 * Structured Field String (`"8e03978e-40d5-43e8-bc93-6894a57f9324"`, RFC 9651); many clients
 * send it bare, so an unquoted value of visible ASCII is accepted too. Parameters after `;`
 * are ignored, as structured fields allow.
 */
export function parseKey(raw: string): string | undefined {
  const value = raw.trim();

  if (value.length === 0) return undefined;

  if (value.charCodeAt(0) !== 34 /* " */) return valid(value) ? value : undefined;

  let out = '';

  for (let i = 1; i < value.length; i++) {
    const c = value[i]!;

    if (c === '\\') {
      const next = value[++i];

      if (next !== '"' && next !== '\\') return undefined;

      out += next;
    } else if (c === '"') {
      const rest = value.slice(i + 1).trim();

      if (rest !== '' && !rest.startsWith(';')) return undefined;

      return out.length > 0 && valid(out) ? out : undefined;
    } else out += c;
  }

  return undefined; // unterminated
}

/** 1 to 255 characters of printable ASCII (space allowed inside a quoted key). */
function valid(key: string): boolean {
  if (key.length > MAX_KEY_LENGTH) return false;

  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i);

    if (c < 0x20 || c > 0x7e) return false;
  }

  return true;
}
