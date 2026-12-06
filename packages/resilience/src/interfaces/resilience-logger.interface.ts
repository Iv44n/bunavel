export interface ResilienceLogger {
  log(message: string): void;
  warn(message: string): void;
}
