const DAY_MS = 24 * 60 * 60 * 1000;

/** The UTC day of a date, as YYYY-MM-DD. */
export function dayOf(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** The UTC day before the one `date` falls on. */
export function previousDay(date: Date): string {
  return dayOf(new Date(date.getTime() - DAY_MS));
}

/** The start of a day and of the next one, as ISO timestamps: the range [since, until). */
export function dayRange(day: string): { since: string; until: string } {
  const since = new Date(`${day}T00:00:00.000Z`);

  return { since: since.toISOString(), until: new Date(since.getTime() + DAY_MS).toISOString() };
}
