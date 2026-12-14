/**
 * True for `UTC` or an IANA `Area/Location` name this runtime knows, such as `Europe/Berlin`.
 * Fixed offsets (`+02:00`, `Etc/GMT-2`) and abbreviations (`CET`, `EST`) are refused: they
 * don't follow a place's daylight saving rules.
 */
export function isTimeZone(name: string): boolean {
  if (name !== 'UTC' && (!name.includes('/') || name.startsWith('Etc/'))) return false;

  try {
    // Throws a RangeError for a name it doesn't know.
    return new Intl.DateTimeFormat('en-US', { timeZone: name }).resolvedOptions().timeZone !== '';
  } catch {
    return false;
  }
}

const formats = new Map<string, Intl.DateTimeFormat>();

function formatFor(timeZone: string): Intl.DateTimeFormat {
  let format = formats.get(timeZone);

  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      timeZoneName: 'longOffset',
    });
    formats.set(timeZone, format);
  }

  return format;
}

/**
 * An instant as wall-clock time in `timeZone`, with its UTC offset on that date:
 * `localIso(new Date('2027-03-28T07:00:00Z'), 'Europe/Berlin')` is `2027-03-28T09:00:00+02:00`.
 */
export function localIso(instant: Date, timeZone: string): string {
  const parts = Object.fromEntries(
    formatFor(timeZone)
      .formatToParts(instant)
      .map((p) => [p.type, p.value]),
  );
  // 'GMT+02:00', or plain 'GMT' at offset zero.
  const offset = parts.timeZoneName === 'GMT' ? '+00:00' : parts.timeZoneName!.slice(3);

  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}${offset}`;
}

/** The calendar date (`YYYY-MM-DD`) of an instant in `timeZone`. */
export function localDate(instant: Date, timeZone: string): string {
  return localIso(instant, timeZone).slice(0, 10);
}
