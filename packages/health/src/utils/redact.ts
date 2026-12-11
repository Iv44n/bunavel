import { redactText } from '@bunavel/core/internal';

/** What a check reads before redacting, and the longest message it reports. */
const MAX_INPUT = 2000;
const MAX_MESSAGE = 300;

/** @internal Strips URLs, credentials and secret pairs from a message, and caps its length. */
export function redact(message: string): string {
  return redactText(message, MAX_INPUT, MAX_MESSAGE);
}

/** @internal `{ message, code? }` for a failed check, with secrets stripped. */
export function describe(error: unknown): { message: string; code?: string } {
  if (!(error instanceof Error)) return { message: redact(String(error)) };

  const code = (error as { code?: unknown }).code;
  const message = redact(error.message || error.name || 'check failed');

  return typeof code === 'string' && code !== '' ? { message, code: redact(code) } : { message };
}

/** @internal A failed part's reason: its error code if it has one, else its message. */
export function reason(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;

    return redact(typeof code === 'string' ? code : error.message);
  }

  return redact(String(error));
}
