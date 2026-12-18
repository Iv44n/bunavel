/**
 * Named 5-field cron expressions for `@Cron()` and `SchedulerRegistry.addCron()`:
 *
 *   @Cron(CronExpression.EVERY_5_MINUTES)
 *
 * The names are those of `@nestjs/schedule`'s `CronExpression`, with the same schedules, so code
 * moving over keeps them. Its sub-minute entries (`EVERY_SECOND`, `EVERY_5_SECONDS`...) are left
 * out: Bun's cron has no seconds field, and `@Interval(ms)` covers them.
 */
export const CronExpression = {
  EVERY_MINUTE: '* * * * *',
  EVERY_5_MINUTES: '*/5 * * * *',
  EVERY_10_MINUTES: '*/10 * * * *',
  EVERY_30_MINUTES: '*/30 * * * *',
  EVERY_HOUR: '0 * * * *',
  EVERY_2_HOURS: '0 */2 * * *',
  EVERY_3_HOURS: '0 */3 * * *',
  EVERY_4_HOURS: '0 */4 * * *',
  EVERY_5_HOURS: '0 */5 * * *',
  EVERY_6_HOURS: '0 */6 * * *',
  EVERY_7_HOURS: '0 */7 * * *',
  EVERY_8_HOURS: '0 */8 * * *',
  EVERY_9_HOURS: '0 */9 * * *',
  EVERY_10_HOURS: '0 */10 * * *',
  EVERY_11_HOURS: '0 */11 * * *',
  EVERY_12_HOURS: '0 */12 * * *',
  EVERY_DAY_AT_1AM: '0 1 * * *',
  EVERY_DAY_AT_2AM: '0 2 * * *',
  EVERY_DAY_AT_3AM: '0 3 * * *',
  EVERY_DAY_AT_4AM: '0 4 * * *',
  EVERY_DAY_AT_5AM: '0 5 * * *',
  EVERY_DAY_AT_6AM: '0 6 * * *',
  EVERY_DAY_AT_7AM: '0 7 * * *',
  EVERY_DAY_AT_8AM: '0 8 * * *',
  EVERY_DAY_AT_9AM: '0 9 * * *',
  EVERY_DAY_AT_10AM: '0 10 * * *',
  EVERY_DAY_AT_11AM: '0 11 * * *',
  EVERY_DAY_AT_NOON: '0 12 * * *',
  EVERY_DAY_AT_1PM: '0 13 * * *',
  EVERY_DAY_AT_2PM: '0 14 * * *',
  EVERY_DAY_AT_3PM: '0 15 * * *',
  EVERY_DAY_AT_4PM: '0 16 * * *',
  EVERY_DAY_AT_5PM: '0 17 * * *',
  EVERY_DAY_AT_6PM: '0 18 * * *',
  EVERY_DAY_AT_7PM: '0 19 * * *',
  EVERY_DAY_AT_8PM: '0 20 * * *',
  EVERY_DAY_AT_9PM: '0 21 * * *',
  EVERY_DAY_AT_10PM: '0 22 * * *',
  EVERY_DAY_AT_11PM: '0 23 * * *',
  EVERY_DAY_AT_MIDNIGHT: '0 0 * * *',
  /** Sundays at midnight. */
  EVERY_WEEK: '0 0 * * 0',
  /** Midnight, Monday to Friday. */
  EVERY_WEEKDAY: '0 0 * * 1-5',
  /** Midnight on Saturdays and Sundays. */
  EVERY_WEEKEND: '0 0 * * 6,0',
  EVERY_1ST_DAY_OF_MONTH_AT_MIDNIGHT: '0 0 1 * *',
  EVERY_1ST_DAY_OF_MONTH_AT_NOON: '0 12 1 * *',
  /** The same schedule as `EVERY_2_HOURS`. */
  EVERY_2ND_HOUR: '0 */2 * * *',
  /** 01:00, 03:00 ... 23:00. */
  EVERY_2ND_HOUR_FROM_1AM_THROUGH_11PM: '0 1-23/2 * * *',
  /** Midnight on the 1st of January, March, May, July, September and November. */
  EVERY_2ND_MONTH: '0 0 1 */2 *',
  /** Midnight on the 1st of January, April, July and October. */
  EVERY_QUARTER: '0 0 1 */3 *',
  /** Midnight on the 1st of January and July. */
  EVERY_6_MONTHS: '0 0 1 */6 *',
  /** Midnight on the 1st of January. */
  EVERY_YEAR: '0 0 1 1 *',
  /** 09:00, 09:30 ... 17:30. */
  EVERY_30_MINUTES_BETWEEN_9AM_AND_5PM: '*/30 9-17 * * *',
  /** 09:00, 09:30 ... 18:30. */
  EVERY_30_MINUTES_BETWEEN_9AM_AND_6PM: '*/30 9-18 * * *',
  /** 10:00, 10:30 ... 19:30. */
  EVERY_30_MINUTES_BETWEEN_10AM_AND_7PM: '*/30 10-19 * * *',
  MONDAY_TO_FRIDAY_AT_1AM: '0 1 * * 1-5',
  MONDAY_TO_FRIDAY_AT_2AM: '0 2 * * 1-5',
  MONDAY_TO_FRIDAY_AT_3AM: '0 3 * * 1-5',
  MONDAY_TO_FRIDAY_AT_4AM: '0 4 * * 1-5',
  MONDAY_TO_FRIDAY_AT_5AM: '0 5 * * 1-5',
  MONDAY_TO_FRIDAY_AT_6AM: '0 6 * * 1-5',
  MONDAY_TO_FRIDAY_AT_7AM: '0 7 * * 1-5',
  MONDAY_TO_FRIDAY_AT_8AM: '0 8 * * 1-5',
  MONDAY_TO_FRIDAY_AT_9AM: '0 9 * * 1-5',
  MONDAY_TO_FRIDAY_AT_09_30AM: '30 9 * * 1-5',
  MONDAY_TO_FRIDAY_AT_10AM: '0 10 * * 1-5',
  MONDAY_TO_FRIDAY_AT_11AM: '0 11 * * 1-5',
  MONDAY_TO_FRIDAY_AT_11_30AM: '30 11 * * 1-5',
  MONDAY_TO_FRIDAY_AT_12PM: '0 12 * * 1-5',
  MONDAY_TO_FRIDAY_AT_1PM: '0 13 * * 1-5',
  MONDAY_TO_FRIDAY_AT_2PM: '0 14 * * 1-5',
  MONDAY_TO_FRIDAY_AT_3PM: '0 15 * * 1-5',
  MONDAY_TO_FRIDAY_AT_4PM: '0 16 * * 1-5',
  MONDAY_TO_FRIDAY_AT_5PM: '0 17 * * 1-5',
  MONDAY_TO_FRIDAY_AT_6PM: '0 18 * * 1-5',
  MONDAY_TO_FRIDAY_AT_7PM: '0 19 * * 1-5',
  MONDAY_TO_FRIDAY_AT_8PM: '0 20 * * 1-5',
  MONDAY_TO_FRIDAY_AT_9PM: '0 21 * * 1-5',
  MONDAY_TO_FRIDAY_AT_10PM: '0 22 * * 1-5',
  MONDAY_TO_FRIDAY_AT_11PM: '0 23 * * 1-5',
} as const;
export type CronExpression = (typeof CronExpression)[keyof typeof CronExpression];
