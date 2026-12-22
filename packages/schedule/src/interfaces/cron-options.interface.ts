export interface CronOptions {
  /** Registry name. Default `ClassName.method`. */
  name?: string;
  /** IANA time zone, e.g. `"UTC"` or `"America/New_York"`. Default: system local. */
  timeZone?: string;
  /** Also run once immediately when the scheduler starts. */
  runOnInit?: boolean;
  enabled?: boolean;
}
