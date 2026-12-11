let lastMs = -1;
let lastIso = '';

/** `new Date(ms).toISOString()`, computed once per millisecond. */
export function isoTime(ms: number): string {
  if (ms !== lastMs) {
    lastMs = ms;
    lastIso = new Date(ms).toISOString();
  }

  return lastIso;
}
