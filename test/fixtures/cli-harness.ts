// Helpers for the CLI tests: run commands in-process with captured output, make temp projects
// whose dependencies are links into this repo (no registry), and run apps until they listen.
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../../packages/cli/src/cli';
import { setSink } from '../../packages/cli/src/utils/logger';

export const REPO = join(import.meta.dir, '..', '..');
export const BIN = join(REPO, 'packages', 'cli', 'src', 'bin.ts');

/** Runs the CLI in-process. `columns` and `color` set the terminal the help is written for. */
export async function runCli(
  argv: string[],
  cwd: string,
  { columns, color = false }: { columns?: number; color?: boolean } = {},
) {
  const out: string[] = [];
  const err: string[] = [];
  const restore = setSink({ out: (t) => out.push(t), err: (t) => err.push(t), color, columns });

  try {
    const code = await main(argv, cwd);

    return { code, out: out.join('\n'), err: err.join('\n') };
  } finally {
    restore();
  }
}

/** A temp folder (realpath: macOS tmpdir is a symlink), removed by the returned cleanup. */
export function tempDir(prefix: string): { dir: string; cleanup: () => void } {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));

  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/**
 * Points every dependency of a generated package.json at this repo: `bunavel` at
 * packages/bunavel, the rest at the repo's own node_modules. `extra` adds more linked deps.
 */
export async function linkDependencies(dir: string, extra: string[] = []): Promise<void> {
  const file = join(dir, 'package.json');
  const pkg = (await Bun.file(file).json()) as Record<string, Record<string, string> | undefined>;
  const link = (name: string) =>
    name === 'bunavel'
      ? `link:${join(REPO, 'packages', 'bunavel')}`
      : `link:${join(REPO, 'node_modules', name)}`;

  for (const field of ['dependencies', 'devDependencies'] as const) {
    const deps = pkg[field];

    if (!deps) continue;

    for (const name of Object.keys(deps))
      if (!deps[name]!.startsWith('workspace:')) deps[name] = link(name);
  }

  pkg.dependencies ??= {};

  for (const name of extra) pkg.dependencies[name] = link(name);

  await Bun.write(file, JSON.stringify(pkg, null, 2) + '\n');
}

/** Runs a command to completion; throws with its output when it fails. */
export async function sh(cmd: string[], cwd: string, env: Record<string, string> = {}) {
  const proc = Bun.spawn(cmd, {
    cwd,
    env: { ...process.env, ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);

  if (code !== 0) throw new Error(`${cmd.join(' ')} exited ${code}\n${stdout}\n${stderr}`);

  return stdout + stderr;
}

export const bunInstall = (dir: string) => sh([process.execPath, 'install', '--no-progress'], dir);

/** Every child started, so none outlives the run whatever fails. */
const children = new Set<Bun.Subprocess>();

export function killAll(): void {
  for (const child of children) child.kill('SIGTERM'); // a CLI forwards it to the app it started

  children.clear();
}

/** Starts a server process and resolves once it prints its URL. */
export async function launch(
  cmd: string[],
  cwd: string,
  env: Record<string, string> = {},
  pattern = /running on (\S+)/,
) {
  const proc = Bun.spawn(cmd, {
    cwd,
    env: { ...process.env, ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  });

  children.add(proc);
  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  let text = '';
  const deadline = Date.now() + 20_000;

  try {
    while (!pattern.test(text)) {
      if (Date.now() > deadline) throw new Error(`no match for ${pattern} in 20 s: ${text}`);

      const timer = Bun.sleep(deadline - Date.now()).then(() => ({ done: true, value: undefined }));
      const { value, done } = await Promise.race([reader.read(), timer]);

      if (done) {
        const stderr = await new Response(proc.stderr).text();

        throw new Error(`exited before listening: ${text}${stderr}`);
      }

      text += decoder.decode(value);
    }
  } catch (error) {
    proc.kill('SIGKILL');
    throw error;
  } finally {
    reader.releaseLock();
  }

  const url = pattern.exec(text)![1]!;

  return {
    url: url.endsWith('/') ? url.slice(0, -1) : url,
    output: () => text,
    async stop() {
      proc.kill('SIGTERM');
      await proc.exited;
      children.delete(proc);
    },
  };
}

/**
 * Port 0 isn't an option through PORT, so pick a free one. Probed on 127.0.0.1: a port another
 * process holds there fails here, though a '*' bind could still share it.
 */
export function freePort(): number {
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response() });
  const port = server.port!;

  server.stop(true);

  return port;
}

/**
 * Launches a server on a free port: `start` gets the port to pass on (`--port` or `PORT`).
 * A probed port is free only when probed: another process can take it before the child
 * binds it, so an EADDRINUSE start is retried on a fresh port (up to 3 tries).
 */
export async function launchOnFreePort(
  start: (port: number) => ReturnType<typeof launch>,
): Promise<Awaited<ReturnType<typeof launch>> & { port: number }> {
  for (let attempt = 1; ; attempt++) {
    const port = freePort();

    try {
      return { ...(await start(port)), port };
    } catch (error) {
      if (attempt >= 3 || !String(error).includes('EADDRINUSE')) throw error;
    }
  }
}
