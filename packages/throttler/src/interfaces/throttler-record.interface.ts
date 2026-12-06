/** A key's hit count in its current window, and the ms until that window ends. */
export interface ThrottlerRecord {
  totalHits: number;
  timeToExpire: number;
}
