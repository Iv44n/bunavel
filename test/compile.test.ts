// Single-file executables (https://bun.com/docs/bundler/executables): builds
// test/fixtures/compiled/main.ts with `bun build --compile`, runs the binary, and requests it.
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const fixture = join(import.meta.dir, 'fixtures', 'compiled');
const out = mkdtempSync(join(tmpdir(), 'bunavel-compile-'));

afterAll(() => rmSync(out, { recursive: true, force: true }));

const build = (args: string[], cwd: string) =>
  Bun.spawnSync([process.execPath, 'build', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });

// Compiling at all may be impossible here (an unsupported platform, a read-only tmpdir):
// try a one-line program first and skip, rather than fail, if even that can't compile.
writeFileSync(join(out, 'probe.ts'), 'console.log(1);\n');
const probe = build(['./probe.ts', '--compile', '--outfile', join(out, 'probe')], out);
const canCompile = probe.exitCode === 0;

rmSync(join(out, 'probe'), { force: true });

/** Every child started, so none outlives the run whatever fails. */
const children = new Set<Bun.Subprocess>();

afterAll(() => {
  for (const child of children) child.kill('SIGKILL');
});

/** Runs the executable and resolves with the URL it prints once it's listening. */
async function launch(bin: string) {
  // cwd elsewhere: the binary must not depend on the source tree being next to it.
  const proc = Bun.spawn([bin], { cwd: out, stdout: 'pipe', stderr: 'pipe' });

  children.add(proc);
  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`no LISTENING line in 15 s; stdout: ${text}`)),
      15_000,
    );
  });

  try {
    while (!/LISTENING \S+\n/.test(text)) {
      // Raced, so a binary that hangs without printing can't stall the test.
      const { value, done } = await Promise.race([reader.read(), timeout]);

      if (done) {
        const stderr = await new Response(proc.stderr).text();

        throw new Error(`exited ${await proc.exited} before listening: ${text}${stderr}`);
      }

      text += decoder.decode(value);
    }
  } catch (error) {
    proc.kill('SIGKILL');
    children.delete(proc);
    throw error;
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }

  return { proc, url: new URL(text.match(/LISTENING (\S+)/)![1]!) };
}

/** SIGTERM, then SIGKILL if it hasn't exited within 5 s. Resolves with the exit code. */
async function stop(proc: Bun.Subprocess): Promise<number | null> {
  proc.kill('SIGTERM');
  const killer = setTimeout(() => proc.kill('SIGKILL'), 5_000);

  try {
    return await proc.exited;
  } finally {
    clearTimeout(killer);
    children.delete(proc);
  }
}

describe.skipIf(!canCompile)('bun build --compile', () => {
  // The README's production command, and the plain one.
  const variants: Array<[string, string[]]> = [
    [
      '--minify --sourcemap --bytecode --format=esm',
      ['--minify', '--sourcemap', '--bytecode', '--format=esm'],
    ],
    ['plain', []],
  ];

  for (const [name, flags] of variants) {
    test(`a compiled app serves routes, validation, a gateway and embedded assets (${name})`, async () => {
      const bin = join(out, `app-${name.length}`);
      const built = build(
        ['./main.ts', '--compile', ...flags, '--asset', './public', '--outfile', bin],
        fixture,
      );

      expect(built.exitCode, built.stderr.toString()).toBe(0);

      const { proc, url } = await launch(bin);

      try {
        const hello = await fetch(new URL('/api/hello/ada', url));

        expect(await hello.json()).toEqual({ message: 'Hello, ada', standalone: true });

        const post = (body: unknown) =>
          fetch(new URL('/api/double', url), {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          });

        expect(await (await post({ n: 21 })).json()).toEqual({ n: 42 });
        expect((await post({ n: 'x' })).status).toBe(400);

        // Embedded with --asset: served from the executable's own filesystem.
        const asset = await fetch(new URL('/static/hello.txt', url));

        expect(asset.status).toBe(200);
        expect(await asset.text()).toBe('embedded asset\n');
        expect(asset.headers.get('content-type')).toStartWith('text/plain');
        expect(asset.headers.get('last-modified')).toBeNull(); // embedded files have no mtime
        const etag = asset.headers.get('etag')!;

        expect(etag).toMatch(/^"f-[0-9a-f]{32}"$/); // strong: a hash of the bytes
        expect(asset.headers.get('accept-ranges')).toBe('bytes');
        const get = (headers: Record<string, string>) =>
          fetch(new URL('/static/hello.txt', url), { headers });

        expect((await get({ 'if-none-match': etag })).status).toBe(304);
        expect((await get({ 'if-none-match': `W/${etag}` })).status).toBe(304); // weak comparison

        // Range requests (Bun serves embedded files whole, so bunavel slices them).
        const range = async (headers: Record<string, string>) => {
          const res = await get(headers);

          return [res.status, await res.text(), res.headers.get('content-range')];
        };

        expect(await range({ range: 'bytes=0-7' })).toEqual([206, 'embedded', 'bytes 0-7/15']);
        expect(await range({ range: 'bytes=9-' })).toEqual([206, 'asset\n', 'bytes 9-14/15']);
        expect(await range({ range: 'bytes=-6' })).toEqual([206, 'asset\n', 'bytes 9-14/15']);
        expect(await range({ range: 'bytes=9-99' })).toEqual([206, 'asset\n', 'bytes 9-14/15']);
        expect(await range({ range: 'bytes=15-' })).toEqual([416, '', 'bytes */15']);
        expect(await range({ range: 'bytes=-0' })).toEqual([416, '', 'bytes */15']);
        // Several ranges, or a malformed one: the whole file.
        expect(await range({ range: 'bytes=0-1,3-4' })).toEqual([200, 'embedded asset\n', null]);
        expect(await range({ range: 'bytes=5-2' })).toEqual([200, 'embedded asset\n', null]);
        // If-Range: only the current (strong) ETag keeps the range; a date never matches.
        expect(await range({ range: 'bytes=0-7', 'if-range': etag })).toEqual([
          206,
          'embedded',
          'bytes 0-7/15',
        ]);
        expect((await range({ range: 'bytes=0-7', 'if-range': '"stale"' }))[0]).toBe(200);
        expect((await range({ range: 'bytes=0-7', 'if-range': new Date().toUTCString() }))[0]).toBe(
          200,
        );
        // Without a real mtime, If-Modified-Since never answers 304.
        const since = await fetch(new URL('/static/hello.txt', url), {
          headers: { 'if-modified-since': new Date().toUTCString() },
        });

        expect(since.status).toBe(200);
        expect((await fetch(new URL('/static/missing.txt', url))).status).toBe(404);

        const wsUrl = new URL('/ws', url);

        wsUrl.protocol = 'ws:';
        const ws = new WebSocket(wsUrl);

        await new Promise((resolve, reject) => {
          ws.onopen = resolve;
          ws.onerror = reject;
        });
        const reply = new Promise((r) => (ws.onmessage = (e) => r(JSON.parse(String(e.data)))));

        ws.send(JSON.stringify({ event: 'echo', data: { a: 1 } }));
        expect(await reply).toEqual({ event: 'echo', data: { a: 1 } });
        ws.close();
      } finally {
        // enableShutdownHooks(): a graceful close, then exit 0.
        const code = await stop(proc);

        rmSync(bin, { force: true });
        expect(code).toBe(0);
      }
    }, 60_000);
  }
});
