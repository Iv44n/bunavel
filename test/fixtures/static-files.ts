import { spyOn } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bunavel, Module } from 'bunavel';

/** Shared by the static-file tests: a public directory with traps, and live-server helpers. */
const base = mkdtempSync(join(tmpdir(), 'bunavel-static-native-'));
process.on('exit', () => rmSync(base, { recursive: true, force: true }));
let dirs = 0;

/** A fresh public directory (tests change files on disk) next to a secret outside it. */
export function fixture(): string {
  const root = join(base, `case-${++dirs}`);
  const pub = join(root, 'public');
  mkdirSync(join(pub, 'docs'), { recursive: true });
  writeFileSync(join(pub, 'app.js'), 'console.log(1)');
  writeFileSync(join(pub, 'a b.txt'), 'spaced');
  writeFileSync(join(pub, 'logo@2x.png'), 'png');
  writeFileSync(join(pub, 'docs', 'index.html'), '<h1>docs</h1>');
  writeFileSync(join(root, 'secret.txt'), 'secret');
  symlinkSync(join(root, 'secret.txt'), join(pub, 'escape.txt'));
  mkdirSync(join(pub, 'trap'));
  symlinkSync(join(root, 'secret.txt'), join(pub, 'trap', 'index.html'));
  writeFileSync(join(pub, '.env'), 'TOKEN=1');
  symlinkSync(join(pub, '.env'), join(pub, 'visible-link'));
  mkdirSync(join(pub, '.git'));
  writeFileSync(join(pub, '.git', 'config'), 'git');
  writeFileSync(join(pub, 'data.abc'), '{}');
  symlinkSync(join(pub, 'data.abc'), join(pub, 'data.json'));
  return pub;
}

@Module({})
export class Empty {}

export async function live(pub: string, native?: boolean, root: typeof Empty = Empty) {
  const app = await Bunavel.create(root);
  app.useStaticAssets(pub, { prefix: '/static', native });
  const server = await app.listen({ port: 0 });
  const at = (path: string, init?: RequestInit) => fetch(new URL(path, server.url), init);
  return { app, server, at };
}

/** Raw request line, so '..' and escapes reach the server as written. */
export function raw(port: number, target: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    let buf = '';
    void Bun.connect({
      hostname: '127.0.0.1',
      port,
      socket: {
        open: (s) =>
          void s.write(`GET ${target} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`),
        data: (_s, d) => void (buf += d.toString()),
        close: () => {
          const [head, ...rest] = buf.split('\r\n\r\n');
          resolve({ status: Number(head!.split(' ')[1]), body: rest.join('\r\n\r\n') });
        },
        error: (_s, e) => reject(e),
      },
    });
  });
}

/** Retries until `check` passes: the JavaScript path learns of disk changes from a watcher. */
export async function eventually(check: () => Promise<void>, timeout = 3000): Promise<void> {
  const until = Date.now() + timeout;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() > until) throw error;
      await Bun.sleep(25);
    }
  }
}

/** How many responses came from JavaScript (each calls Bun.file()); natively served ones don't. */
export async function jsCalls(fn: () => Promise<unknown>): Promise<number> {
  const spy = spyOn(Bun, 'file');
  try {
    await fn();
    return spy.mock.calls.length;
  } finally {
    spy.mockRestore();
  }
}
