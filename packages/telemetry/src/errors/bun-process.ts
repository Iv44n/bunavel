import { safeString } from './exception-attributes';

/** Under `--watch` or `--hot`, Bun prints an unhandled rejection and keeps the process. */
export function watching(): boolean {
  // process.execArgv holds BUN_OPTIONS' flags too (first, then the command line's).
  return process.execArgv.some(
    (f) => f === '--watch' || f === '--hot' || f.startsWith('--watch=') || f.startsWith('--hot='),
  );
}

/**
 * `--unhandled-rejections=<mode>` as Bun was started with, if it was: the last one given,
 * as Bun reads it (process.execArgv holds BUN_OPTIONS' flags first, then the command line's).
 */
export function rejectionMode(): string | undefined {
  const args = process.execArgv;
  let mode: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;

    if (arg.startsWith('--unhandled-rejections=')) mode = arg.slice(23);
    else if (arg === '--unhandled-rejections') mode = args[i + 1];
  }

  return mode;
}

/** What Bun prints for an unhandled rejection before it exits. */
export function printLikeBun(reason: unknown): void {
  const names: Record<string, string> = { darwin: 'macOS', linux: 'Linux', win32: 'Windows' };
  const os = names[process.platform];
  let text: string;

  const colors = process.stderr.isTTY === true;

  try {
    // Bun's layout: an Error inspected; another object under an `error` line; a primitive
    // as `error: <it>` and then itself.
    if (reason instanceof Error) text = Bun.inspect(reason, { colors });
    else if (typeof reason === 'object' && reason !== null)
      text = `error\n${Bun.inspect(reason, { colors })}`;
    else text = `error: ${safeString(reason)}\n${safeString(reason)}`;
  } catch {
    text = `error: ${safeString(reason)}`;
  }

  process.stderr.write(
    `${text.trimEnd()}\n\nBun v${Bun.version} (${os ?? process.platform} ${process.arch})\n`,
  );
}

/** The warning Bun writes for a rejection under the `warn` modes. */
export function warnLikeBun(reason: unknown): void {
  let text: string;

  try {
    text = reason instanceof Error ? (reason.stack ?? safeString(reason)) : safeString(reason);
  } catch {
    text = safeString(reason);
  }

  process.emitWarning(text, 'UnhandledPromiseRejectionWarning');
  process.emitWarning(
    'Unhandled promise rejection. This error originated either by throwing inside of an async function without a catch block, or by rejecting a promise which was not handled with .catch(). To terminate the bun process on unhandled promise rejection, use the CLI flag `--unhandled-rejections=strict`.',
    'UnhandledPromiseRejectionWarning',
  );
}
