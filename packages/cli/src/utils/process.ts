import { constants } from 'node:os';

/**
 * Runs a command with the terminal attached and resolves with its exit code. `env` is the
 * child's whole environment (default: this process's).
 *
 * Signals: in a terminal, Ctrl-C reaches the child directly (same process group), every time
 * it's pressed, so the CLI never forwards SIGINT there: an extra one would land mid-shutdown.
 * Without a terminal (a supervisor or `kill -INT` signalling the CLI alone), the first SIGINT
 * is forwarded once; if the child got the group's signal too, bunavel's shutdown hooks treat
 * the second as a wait for the same shutdown. SIGTERM and SIGHUP are forwarded.
 */
export async function runAttached(
  cmd: string[],
  options: { cwd: string; env?: Record<string, string | undefined> },
): Promise<number> {
  const child = Bun.spawn(cmd, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    stdio: ['inherit', 'inherit', 'inherit'],
  });
  let forwarded = false;

  const onInt = () => {
    if (process.stdin.isTTY || forwarded) return;

    forwarded = true;
    child.kill('SIGINT');
  };

  const forward = (signal: NodeJS.Signals) => () => child.kill(signal);
  const onTerm = forward('SIGTERM');
  const onHup = forward('SIGHUP');

  process.on('SIGINT', onInt);
  process.on('SIGTERM', onTerm);
  process.on('SIGHUP', onHup);

  try {
    const code = await child.exited;

    if (child.signalCode) {
      const number = constants.signals[child.signalCode as keyof typeof constants.signals];

      return 128 + (number ?? 1);
    }

    return code;
  } finally {
    process.off('SIGINT', onInt);
    process.off('SIGTERM', onTerm);
    process.off('SIGHUP', onHup);
  }
}
