/** Milliseconds, or a string such as `'500ms'`, `'30s'`, `'5m'`, `'1h'`, `'1d'`. */
export type Duration = number | `${number}${'ms' | 's' | 'm' | 'h' | 'd'}`;

export type LeadershipLostReason =
  /** The lease was lost (renewal refused, or its ttl passed without one). */
  | 'lost'
  /** The application is shutting down; leadership is handed over. */
  | 'shutdown'
  /** `onLeadershipAcquired` threw; this instance stepped down. */
  | 'error';
