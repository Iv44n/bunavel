/** The three HTTP-date shapes (RFC 9110 §5.6.7): IMF-fixdate, RFC 850 and asctime. */
const IMF_FIXDATE = /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/;
const RFC_850 = /^[A-Z][a-z]+, \d{2}-[A-Z][a-z]{2}-\d{2} \d{2}:\d{2}:\d{2} GMT$/;
const ASCTIME = /^[A-Z][a-z]{2} [A-Z][a-z]{2} [ \d]\d \d{2}:\d{2}:\d{2} \d{4}$/;

/**
 * Milliseconds to wait from a `Retry-After` header: whole seconds (digits only) or an
 * HTTP-date (one in the past is 0). Undefined when absent or anything else (`1.5`, `-5`), as
 * Date.parse() reads such strings as dates.
 */
export function parseRetryAfter(value: string | null, now = Date.now()): number | undefined {
  if (value === null) return undefined;

  const text = value.trim();

  if (/^\d+$/.test(text)) return Number(text) * 1000;

  let date: number;

  if (IMF_FIXDATE.test(text) || RFC_850.test(text)) date = Date.parse(text);
  // asctime has no zone, and is GMT.
  else if (ASCTIME.test(text)) date = Date.parse(`${text} GMT`);
  else return undefined;

  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}
