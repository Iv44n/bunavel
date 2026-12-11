import { MAX_DEFER_MS } from '../queue.constants';

/**
 * The waits of the put-backs that fit in `maxWait` (each about the time waited so far, from
 * `delay` up to 30 s), computing at most `upTo` of them.
 */
export function putBackSchedule(maxWait: number, delay: number, upTo: number): number[] {
  const waits: number[] = [];
  let waited = 0;

  while (waited < maxWait && waits.length < upTo) {
    const wait = Math.max(1, Math.min(Math.max(delay, waited), MAX_DEFER_MS, maxWait - waited));

    waits.push(wait);
    waited += wait;
  }

  return waits;
}
