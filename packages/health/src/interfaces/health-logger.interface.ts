/** Where state changes of checks are reported. Messages are already free of URLs and secrets. */
export interface HealthLogger {
  warn(message: string): void;
  log(message: string): void;
}
