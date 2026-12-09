/** Where formatted lines go. Never throws into the caller. */
export interface LogSink {
  write(line: string): void;
  /** Writes what is buffered; resolves once the destination took it. Never rejects. */
  flush(): Promise<void>;
  /** Writes what is buffered before returning, where the destination allows (exit, fatal). */
  flushSync(exiting?: boolean): void;
  /** Flushes, then closes what the sink opened itself (a file). */
  close(): Promise<void>;
  /** Lines written, and lines dropped because the destination was too slow or failed. */
  readonly stats: { written: number; dropped: number };
}

/** What a BufferedSink writes to: a FileSink, a stream, a function. */
export interface SinkTarget {
  write(data: string): unknown;
  flush?(): unknown;
  end?(): unknown;
  /** The file descriptor behind it, for synchronous writes on exit. */
  fd?: number;
  /** Opened by the logger (a file): ended on close(). */
  owned?: boolean;
}
