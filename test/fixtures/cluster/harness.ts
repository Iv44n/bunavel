// Runs a Bunavel.cluster() app in a child process for test/cluster*.test.ts and reads the
// `ready <index> <count> <pid> <pool>` lines its workers print. Every PID seen is recorded, so
// cleanup() can SIGKILL leftovers by PID (never by name or port).
import type { Subprocess } from 'bun';

export interface Ready {
  index: number;
  count: number;
  pid: number;
  pool: string;
}

export function freePort(): number {
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response() });
  const port = server.port!;

  void server.stop(true);

  return port;
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);

    return true;
  } catch {
    return false;
  }
}

export async function until(check: () => boolean, ms: number, what: string): Promise<void> {
  const end = Date.now() + ms;

  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out after ${ms}ms waiting for ${what}`);

    await Bun.sleep(25);
  }
}

const pids = new Set<number>();

export class ClusterRun {
  readonly proc: Subprocess<'ignore', 'pipe', 'pipe'>;
  readonly ready: Ready[] = [];
  output = '';

  constructor(cmd: string[], env: Record<string, string>) {
    this.proc = Bun.spawn(cmd, {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    pids.add(this.proc.pid);
    void this.read(this.proc.stdout);
    void this.read(this.proc.stderr);
  }

  private async read(stream: ReadableStream<Uint8Array>) {
    const decoder = new TextDecoder();
    let buffered = '';

    for await (const bytes of stream) {
      const chunk = decoder.decode(bytes, { stream: true });

      this.output += chunk;
      buffered += chunk;

      let nl: number;

      while ((nl = buffered.indexOf('\n')) >= 0) {
        const line = buffered.slice(0, nl);

        buffered = buffered.slice(nl + 1);

        const m = /^ready (\d+) (\d+) (\d+) (\S+)$/.exec(line);

        if (m) {
          const pid = Number(m[3]);

          pids.add(pid);
          this.ready.push({ index: Number(m[1]), count: Number(m[2]), pid, pool: m[4]! });
        }
      }
    }
  }

  /** The latest ready line per worker index, once every index in 0..count-1 has one. */
  async allReady(count: number, ms = 15_000): Promise<Ready[]> {
    await until(
      () => new Set(this.ready.map((r) => r.index)).size >= count,
      ms,
      `${count} workers (output so far:\n${this.output})`,
    );

    const latest = new Map<number, Ready>();

    for (const r of this.ready) latest.set(r.index, r);

    return [...latest.values()].sort((a, b) => a.index - b.index);
  }
}

/** SIGKILLs every process a test started that is still alive. */
export function cleanup(): void {
  for (const pid of pids) if (alive(pid)) process.kill(pid, 'SIGKILL');

  pids.clear();
}
