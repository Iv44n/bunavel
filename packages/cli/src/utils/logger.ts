/** Where the CLI writes. Tests swap it with `setSink()` to capture output. */
export interface Sink {
  out(text: string): void;
  err(text: string): void;
  color: boolean;
}

const defaultSink: Sink = {
  out: (text) => process.stdout.write(text + '\n'),
  err: (text) => process.stderr.write(text + '\n'),
  color: Boolean(process.stdout.isTTY) && !process.env.NO_COLOR,
};

let sink = defaultSink;

/** Redirects output; returns a function that restores the previous sink. */
export function setSink(next: Sink): () => void {
  const previous = sink;
  sink = next;
  return () => {
    sink = previous;
  };
}

const paint = (code: number) => (text: string) =>
  sink.color ? `\x1b[${code}m${text}\x1b[0m` : text;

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
  warn: (text: string) => sink.err(c.yellow(text)),
  error: (text: string) => sink.err(c.red(text)),
};

/** An error whose message is meant for the user as is (no stack trace). */
export class CliError extends Error {
  override name = 'CliError';
}
