import type { ScheduleLogger } from './schedule-logger.interface';

export interface ScheduleModuleOptions {
  logger?: ScheduleLogger;
  /** Max ms to wait on shutdown for jobs that are mid-run. Default 10_000. */
  shutdownTimeout?: number;
}
