import { isThenable } from '@bunavel/core/internal';
import { writeSync } from 'node:fs';
import type { LogBufferOptions } from '../interfaces/logger-module-options.interface';
import type { LogSink, SinkTarget } from '../interfaces/log-sink.interface';
import { DEFAULT_BUFFER } from '../logger.constants';
import { flushOnExit } from './exit-flush';

/**
 * Batches lines in memory and hands them to the destination (a Bun FileSink) every
 * `flushInterval` ms or `size` characters. While a write is pending (a slow pipe), nothing
 * more is handed over: lines collect here up to `maxBuffered` characters, and past that are
 * dropped and counted, so memory stays bounded. The next write starts with a line saying
 * how many were dropped. Errors from the destination drop the batch; nothing is thrown.
 */
export class BufferedSink implements LogSink {
  /** Buffered lines, concatenated (a rope until written: cheaper than an array and a join). */
  private buffered = '';
  private lines = 0;
  private size = 0;
  private pending: Promise<void> | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private unreported = 0;
  /** The batch handed to the destination whose write is still pending. */
  private inFlight: { text: string; lines: number } | undefined;
  /** Batches handed over so far; those up to `abandoned` were given up on by close(). */
  private batches = 0;
  private abandoned = 0;
  private pendingLines = 0;
  private closed = false;
  readonly stats = { written: 0, dropped: 0 };
  private readonly unregister: () => void;

  constructor(
    private readonly target: SinkTarget,
    private readonly options: LogBufferOptions | false,
    /** The line that reports `n` dropped lines, in the destination's format. */
    private readonly notice: (dropped: number) => string,
  ) {
    this.unregister = flushOnExit(this);
  }

  write(line: string): void {
    if (this.closed) return this.writeAfterClose(line);

    // Unbuffered still holds lines while a write is pending: bounded the same way.
    const max = this.options ? this.options.maxBuffered : DEFAULT_BUFFER.maxBuffered;

    if (this.size + line.length > max) {
      this.stats.dropped++;
      this.unreported++;

      return;
    }

    this.buffered += line;
    this.lines++;
    this.size += line.length;

    if (!this.options || this.size >= this.options.size) {
      void this.drain();
    } else if (this.timer === undefined) {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        void this.drain();
      }, this.options.flushInterval);
      this.timer.unref?.();
    }
  }

  /** Writes what is buffered; gives up waiting after `timeoutMs` (a stalled destination). */
  flush(timeoutMs = EXIT_BUDGET_MS): Promise<void> {
    return withinDeadline(this.drain(), timeoutMs).then(() => {});
  }

  /** Hands the buffer over; while a write is pending, waits for it and then goes on. */
  private drain(): Promise<void> {
    if (this.pending) return this.pending;

    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }

    if (this.size === 0 && this.unreported === 0) return Promise.resolve();

    const data = this.take();
    let waiting: Promise<unknown> | undefined;

    try {
      const wrote = this.target.write(data.text);
      const flushed = this.target.flush?.();

      // Both awaited: a write that rejects while flush() resolves is a failed batch, not an
      // unhandled rejection.
      if (isThenable(wrote) || isThenable(flushed)) waiting = Promise.all([wrote, flushed]);
    } catch {
      this.failed(data.lines);

      return Promise.resolve();
    }

    if (!waiting) {
      this.stats.written += data.lines;

      return Promise.resolve();
    }

    // A write is pending in the destination (see flushSync()).
    this.inFlight = data;
    // A batch close() gave up on (and counted) isn't counted again when it settles late.
    const batch = ++this.batches;

    this.pendingLines = data.lines;
    const pending = waiting.then(
      () => {
        if (batch > this.abandoned) this.stats.written += data.lines;
      },
      () => {
        if (batch > this.abandoned) this.failed(data.lines);
      },
    );

    this.pending = pending.finally(() => {
      this.inFlight = undefined;
      this.pending = undefined;

      // Lines that came in meanwhile go next.
      if (this.size > 0 || this.unreported > 0) return this.drain();

      return undefined;
    });

    return this.pending;
  }

  private take(): { text: string; lines: number } {
    const lines = this.lines;
    let text = this.buffered;

    if (this.unreported > 0) {
      text = this.notice(this.unreported) + text;
      this.unreported = 0;
    }

    this.buffered = '';
    this.lines = 0;
    this.size = 0;

    return { text, lines };
  }

  private failed(lines: number): void {
    this.stats.dropped += lines;
    this.unreported += lines;
  }

  /**
   * Writes what is buffered before returning (process exit, fatal). Bun doesn't drain a
   * FileSink on process.exit(), so on a file descriptor the batch whose write is still
   * pending there (a full pipe) is written again first, then the buffer, waiting for a slow
   * reader within EXIT_BUDGET_MS; lines that still can't be written count as dropped. The
   * FileSink may have written the start of that batch already, which then appears twice:
   * a repeated fragment rather than lost lines (the fatal one included).
   */
  flushSync(exiting = false): void {
    const fd = this.target.fd;

    // Not exiting (fatal): the process goes on, so the FileSink finishes its pending batch;
    // the rest queues behind it there, in order.
    if (!exiting && this.inFlight) return this.handOver();

    const inFlight = fd !== undefined ? this.inFlight : undefined;

    this.inFlight = undefined;

    if (!inFlight && this.size === 0 && this.unreported === 0) return;

    const data = this.size > 0 || this.unreported > 0 ? this.take() : undefined;

    if (fd !== undefined) {
      const deadline = Date.now() + EXIT_BUDGET_MS;

      for (const batch of [inFlight, data]) {
        if (!batch) continue;

        if (writeAllSync(fd, batch.text, deadline)) this.stats.written += batch.lines;
        else this.stats.dropped += batch.lines;
      }

      return;
    }

    if (data) this.handOver(data);
  }

  /** Writes the buffer (or `data`) to the destination now, without waiting on it. */
  private handOver(data = this.size > 0 || this.unreported > 0 ? this.take() : undefined): void {
    if (!data) return;

    // Behind a pending batch, it is part of what an exit must write again.
    if (this.inFlight)
      this.inFlight = {
        text: this.inFlight.text + data.text,
        lines: this.inFlight.lines + data.lines,
      };

    try {
      this.target.write(data.text);
      this.target.flush?.();
      this.stats.written += data.lines;
    } catch {
      this.failed(data.lines);
    }
  }

  /**
   * Writes what is left and closes, within `timeoutMs`. A destination that doesn't take it
   * in time (a stalled pipe) doesn't hang app.close(): the batch it holds counts as dropped,
   * and the rest is written synchronously where there is a file descriptor (within the same
   * exit budget), dropped otherwise.
   */
  async close(timeoutMs = EXIT_BUDGET_MS): Promise<void> {
    if (this.closed) return;

    const drained = await withinDeadline(
      (async () => {
        await this.drain();

        while (this.pending) await this.pending;
      })(),
      timeoutMs,
    );

    this.closed = true;
    this.unregister();

    if (!drained) {
      if (this.pending && this.batches > this.abandoned) this.stats.dropped += this.pendingLines;

      this.abandoned = this.batches;
      this.inFlight = undefined;
      const rest = this.size > 0 || this.unreported > 0 ? this.take() : undefined;
      const fd = this.target.fd;

      if (rest) {
        if (fd !== undefined && writeAllSync(fd, rest.text, Date.now() + EXIT_BUDGET_MS))
          this.stats.written += rest.lines;
        else this.stats.dropped += rest.lines;
      }
    }

    if (this.target.owned) {
      try {
        await withinDeadline(Promise.resolve(this.target.end?.()), timeoutMs);
      } catch {}
    }
  }

  /** A line logged after close() (a late shutdown hook): written at once where possible. */
  private writeAfterClose(line: string): void {
    if (this.target.owned || this.target.fd === undefined) {
      this.stats.dropped++;

      return;
    }

    if (writeAllSync(this.target.fd, line, Date.now() + EXIT_BUDGET_MS)) this.stats.written++;
    else this.stats.dropped++;
  }
}

/** How long an exit's synchronous flush, or close(), waits for a slow reader (a full pipe). */
const EXIT_BUDGET_MS = 2000;

/** Whether `work` settled within `ms` (it goes on either way). Never rejects. */
async function withinDeadline(work: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
    timer.unref?.();
  });

  try {
    return await Promise.race([
      work.then(
        () => true,
        () => true,
      ),
      late,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const pause = new Int32Array(new SharedArrayBuffer(4));

/**
 * writeSync until all of `text` is written (a pipe takes it in parts): on EAGAIN, a short
 * blocking pause (1 to 20 ms), until `deadline`. False when it couldn't finish. Never throws.
 */
function writeAllSync(fd: number, text: string, deadline: number): boolean {
  let buf = Buffer.from(text);
  let wait = 1;

  while (buf.length > 0) {
    try {
      buf = buf.subarray(writeSync(fd, buf));
      wait = 1;
    } catch (error) {
      if ((error as { code?: string }).code !== 'EAGAIN' || Date.now() >= deadline) return false;

      Atomics.wait(pause, 0, 0, wait);
      wait = Math.min(wait * 2, 20);
    }
  }

  return true;
}
