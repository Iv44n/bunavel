import type { JobState } from '../queue.types';

export interface FailedJobSummary {
  id: string | undefined;
  name: string;
  failedReason: string;
  attemptsMade: number;
  /** When the job was created (ms since epoch). */
  timestamp: number;
  finishedOn: number | undefined;
}

export interface QueueSummary {
  name: string;
  prefix: string;
  paused: boolean;
  counts: Record<JobState, number>;
  /** Most recent failures first. Job data is left out: it may hold personal data. */
  failed: FailedJobSummary[];
}
