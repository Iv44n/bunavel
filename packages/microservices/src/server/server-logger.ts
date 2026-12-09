export interface ServerLogger {
  error(message: string, error?: unknown): void;
  warn(message: string): void;
  /** Optional: detail a transport notes once, such as an optimization it couldn't apply. */
  debug?(message: string): void;
}

/** How long a message's scope waits for work an abort left running, and who warns. */
export interface Abandon {
  timeout: number;
  warn(message: string): void;
}
