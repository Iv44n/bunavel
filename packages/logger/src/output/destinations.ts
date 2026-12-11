import { closeSync, openSync } from 'node:fs';
import type { FileSink } from 'bun';
import type { LogDestination, LoggerLike } from '../interfaces/log-destination.interface';
import type { LogBufferOptions } from '../interfaces/logger-module-options.interface';
import type { LogSink, SinkTarget } from '../interfaces/log-sink.interface';
import { BufferedSink } from './buffered-sink';

/** One FileSink per standard stream for the whole process: every logger shares it. */
const shared = new Map<number, FileSink>();

function stdWriter(fd: 1 | 2): FileSink {
  let writer = shared.get(fd);

  if (!writer) {
    writer = (fd === 1 ? Bun.stdout : Bun.stderr).writer();
    shared.set(fd, writer);
  }

  return writer;
}

function fileSinkTarget(
  writer: FileSink,
  fd: number,
  owned: boolean,
  close?: () => void,
): SinkTarget {
  return {
    write: (data) => writer.write(data),
    flush: () => writer.flush(),
    end: async () => {
      await writer.end();
      close?.();
    },
    fd,
    owned,
  };
}

/** A pino or console-like logger: it formats and writes, we hand it records. */
export function isLoggerLike(value: unknown): value is LoggerLike {
  if (value === null || typeof value !== 'object') return false;

  const v = value as Record<string, unknown>;

  return (
    typeof v.info === 'function' && typeof v.error === 'function' && typeof v.write !== 'function'
  );
}

/** The sink for a destination; undefined for a LoggerLike (records go to it directly). */
export function createSink(
  destination: LogDestination,
  buffer: LogBufferOptions | false,
  notice: (dropped: number) => string,
): LogSink | undefined {
  if (isLoggerLike(destination)) return undefined;

  let target: SinkTarget;

  if (destination === 'stdout') target = fileSinkTarget(stdWriter(1), 1, false);
  else if (destination === 'stderr') target = fileSinkTarget(stdWriter(2), 2, false);
  else if ('path' in destination && typeof destination.path === 'string') {
    const fd = openSync(destination.path, 'a');

    target = fileSinkTarget(Bun.file(fd).writer(), fd, true, () => closeSync(fd));
  } else {
    const w = destination as { write(d: string): unknown; flush?(): unknown; end?(): unknown };

    if (typeof w.write !== 'function')
      throw new Error(
        'LoggerModule: destination must be stdout, stderr, { path }, a writable or a logger',
      );

    target = {
      write: (data) => w.write(data),
      flush: w.flush && (() => w.flush!()),
      end: w.end && (() => w.end!()),
    };
  }

  return new BufferedSink(target, buffer, notice);
}
