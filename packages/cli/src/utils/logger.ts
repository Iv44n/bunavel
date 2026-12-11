/** Where the CLI writes. Tests swap it with `setSink()` to capture output. */
export interface Sink {
  out(text: string): void;
  err(text: string): void;
  /** Colour for `out` (and text built with `c`). */
  color: boolean;
  /** Colour for `err`: decided by stderr's own terminal. `color` when not set. */
  errColor?: boolean;
  /** Terminal width for help; `process.stdout.columns` (or 80) when not set. */
  columns?: number;
}

/**
 * Whether a stream gets colour: `FORCE_COLOR` (anything but '', 0 or false) turns it on even when
 * piped; otherwise only a terminal gets it, never with `NO_COLOR` set to anything but ''
 * (no-color.org) or `TERM=dumb`.
 */
export function useColor(
  isTTY: boolean | undefined,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const force = env.FORCE_COLOR;

  if (force !== undefined && force !== '') return force !== '0' && force !== 'false';

  return Boolean(isTTY) && !env.NO_COLOR && env.TERM !== 'dumb';
}

const defaultSink: Sink = {
  out: (text) => process.stdout.write(text + '\n'),
  err: (text) => process.stderr.write(text + '\n'),
  color: useColor(process.stdout.isTTY),
  errColor: useColor(process.stderr.isTTY),
};

let sink = defaultSink;
/** Where log.data() writes while progressToStderr() is on: the stdout it took over. */
let dataOut: ((text: string) => void) | undefined;

/** Redirects output; returns a function that restores the previous sink. */
export function setSink(next: Sink): () => void {
  const previous = sink;

  sink = next;

  return () => {
    sink = previous;
  };
}

const paint =
  (code: number, stream: 'out' | 'err' = 'out') =>
  (text: string) =>
    (stream === 'err' ? (sink.errColor ?? sink.color) : sink.color)
      ? `\x1b[${code}m${text}\x1b[0m`
      : text;

/** The width help wraps to: the sink's, else the terminal's, else 80 (at least 40). */
export function outputColumns(): number {
  return Math.max(40, sink.columns ?? (process.stdout.columns || 80));
}

export const c = {
  bold: paint(1),
  dim: paint(2),
  red: paint(31),
  green: paint(32),
  yellow: paint(33),
  blue: paint(34),
  cyan: paint(36),
};

export const log = {
  info: (text: string) => sink.out(text),
  success: (text: string) => sink.out(c.green(text)),
  warn: (text: string) => sink.err(paint(33, 'err')(text)),
  error: (text: string) => sink.err(paint(31, 'err')(text)),
  /** A dim line on stderr, under an error: what to run or read next. */
  hint: (text: string) => sink.err(paint(2, 'err')(text)),
  /** Output meant for a program (a JSON report): stdout, as is, even under progressToStderr(). */
  data: (text: string) => (dataOut ?? sink.out)(text),
};

/**
 * Sends the progress lines (log.info, log.success) to stderr, so stdout carries only
 * log.data(). Returns a function that undoes it.
 */
export function progressToStderr(): () => void {
  const previous = sink;

  dataOut = previous.out;
  sink = { ...previous, out: previous.err, color: previous.errColor ?? previous.color };

  return () => {
    sink = previous;
    dataOut = undefined;
  };
}

/** An error whose message is meant for the user as is (no stack trace). */
export class CliError extends Error {
  override name = 'CliError';
}
