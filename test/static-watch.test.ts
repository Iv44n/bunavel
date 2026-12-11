import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import { appendFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  REBUILD_TIMING,
  RebuildScheduler,
} from '../packages/http/src/application/rebuild-scheduler';
import { DirWatcher, WATCH_TIMING } from '../packages/http/src/http/static/dir-watcher';
import { eventually, fixture, jsCalls, live } from './fixtures/static-files';

const timing = { ...REBUILD_TIMING };
const watchTiming = { ...WATCH_TIMING };
const restore: Array<() => void> = [];

afterEach(() => {
  Object.assign(REBUILD_TIMING, timing);
  Object.assign(WATCH_TIMING, watchTiming);

  for (const fn of restore.splice(0)) fn();
});

const realWatch = fs.watch;

type Watch = typeof fs.watch;

/** Replaces fs.watch for DirWatcher until the test ends. */
function stubWatch(impl: (...args: Parameters<Watch>) => fs.FSWatcher) {
  const spy = spyOn(fs, 'watch').mockImplementation(impl as Watch);

  restore.push(() => spy.mockRestore());

  return spy;
}

const enospc = () => {
  throw Object.assign(new Error('ENOSPC: no space left on device, watch'), { code: 'ENOSPC' });
};

/** A watcher that never reports anything (its events were lost). */
const deaf = () =>
  Object.assign(new EventEmitter(), {
    close() {},
    ref() {
      return this;
    },
    unref() {
      return this;
    },
  }) as unknown as fs.FSWatcher;

function warnings(): string[] {
  const seen: string[] = [];
  const spy = spyOn(console, 'warn').mockImplementation(
    (msg: unknown) => void seen.push(String(msg)),
  );

  restore.push(() => spy.mockRestore());

  return seen;
}

/** Swaps `name` for a symlink to the secret next to the directory. */
function swapForSecret(pub: string, name: string) {
  unlinkSync(join(pub, name));
  symlinkSync(join(dirname(pub), 'secret.txt'), join(pub, name));
}

describe('rebuilds under churn', () => {
  test('a file appended every millisecond does not hold the rebuild off', async () => {
    const pub = fixture();
    const { app, at } = await live(pub);
    const writer = setInterval(() => appendFileSync(join(pub, 'access.log'), 'x\n'), 1);

    try {
      const etag = (await at('/static/app.js')).headers.get('etag')!;

      await Bun.sleep(100);
      writeFileSync(join(pub, 'app.js'), 'changed while busy');
      swapForSecret(pub, 'logo@2x.png');
      const start = performance.now();

      await eventually(async () => {
        expect((await at('/static/logo@2x.png')).status).toBe(404);
        expect((await at('/static/app.js', { headers: { 'if-none-match': etag } })).status).toBe(
          200,
        );
      }, 1500);
      expect(performance.now() - start).toBeLessThan(1500);
    } finally {
      clearInterval(writer);
      await app.close();
    }
  });

  test('the scheduler absorbs events while armed and spaces rebuilds by their duration', async () => {
    const runs: number[] = [];
    let cost = 0;
    const scheduler = new RebuildScheduler(
      () => {
        runs.push(performance.now());
        const until = performance.now() + cost;

        while (performance.now() < until);
      },
      () => false,
    );

    try {
      // Events every 5 ms: the first arms the timer, the rest don't push it back.
      const start = performance.now();
      const spam = setInterval(() => scheduler.schedule(), 5);

      await Bun.sleep(200);
      clearInterval(spam);
      expect(runs[0]! - start).toBeLessThan(120);
      // A 30 ms rebuild: the next starts no sooner than 10 × 30 ms later.
      cost = 30;
      runs.length = 0;
      const spam2 = setInterval(() => scheduler.schedule(), 2);

      await Bun.sleep(1000);
      clearInterval(spam2);
      expect(runs.length).toBeGreaterThanOrEqual(2);

      for (let i = 1; i < runs.length; i++) expect(runs[i]! - runs[i - 1]!).toBeGreaterThan(280);
    } finally {
      scheduler.close();
    }
  });
});

describe('a watcher that fails', () => {
  test("one that can't start leaves the directory to JavaScript, with one warning", async () => {
    const seen = warnings();
    const spy = stubWatch(enospc);
    const pub = fixture();
    const { app, at } = await live(pub);

    try {
      expect(seen.filter((m) => m.includes(pub) && m.includes('ENOSPC'))).toHaveLength(1);
      const res = await at('/static/app.js');
      const etag = res.headers.get('etag')!;

      expect(await jsCalls(() => at('/static/app.js'))).toBeGreaterThan(0);
      // Changes show at once: JavaScript checks every hit.
      writeFileSync(join(pub, 'app.js'), 'changed, no watcher');
      expect((await at('/static/app.js', { headers: { 'if-none-match': etag } })).status).toBe(200);
      swapForSecret(pub, 'logo@2x.png');
      expect((await at('/static/logo@2x.png')).status).toBe(404);
      // Misses don't retry the watch on every request.
      const before = spy.mock.calls.length;

      for (let i = 0; i < 300; i++) await at(`/static/docs/none${i}`);

      expect(spy.mock.calls.length - before).toBeLessThanOrEqual(2);
    } finally {
      await app.close();
    }
  });

  test('one that breaks later moves the directory to JavaScript', async () => {
    const seen = warnings();
    const trees: fs.FSWatcher[] = [];

    stubWatch((...args) => {
      const w = (realWatch as (...a: unknown[]) => fs.FSWatcher)(...args);

      if (typeof args[1] === 'object' && args[1] !== null && 'recursive' in args[1]) trees.push(w);

      return w;
    });
    const pub = fixture();
    const { app, at } = await live(pub);

    try {
      expect(await jsCalls(() => at('/static/app.js'))).toBe(0);
      trees.at(-1)!.emit('error', new Error('EMFILE: too many open files, watch'));
      await eventually(async () => {
        expect(await jsCalls(() => at('/static/app.js'))).toBeGreaterThan(0);
      }, 1000);
      expect(seen.filter((m) => m.includes(pub) && m.includes('EMFILE'))).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  test('ensure() retries a failed watch at most every 5 s', () => {
    const spy = stubWatch(enospc);
    const pub = fixture();
    const watcher = new DirWatcher(pub);

    for (let i = 0; i < 100; i++) watcher.ensure(fs.realpathSync(pub));

    expect(watcher.active).toBe(false);
    expect(watcher.failure).toContain('ENOSPC');
    expect(spy.mock.calls.length).toBeLessThanOrEqual(2); // the tree and the parent, once
    watcher.close();
  });
});

describe('the resync backstop', () => {
  test('catches changes whose events were lost', async () => {
    REBUILD_TIMING.resyncMs = 100;
    stubWatch(deaf);
    const pub = fixture();
    const { app, at } = await live(pub);

    try {
      const etag = (await at('/static/app.js')).headers.get('etag')!;

      writeFileSync(join(pub, 'app.js'), 'changed silently');
      swapForSecret(pub, 'logo@2x.png');
      await eventually(async () => {
        expect((await at('/static/app.js', { headers: { 'if-none-match': etag } })).status).toBe(
          200,
        );
        expect((await at('/static/logo@2x.png')).status).toBe(404);
      }, 1500);
    } finally {
      await app.close();
    }
  });

  test('a watch that just started rescans once, for changes made before it reports events', async () => {
    stubWatch(deaf); // every event lost; the periodic resync stays at its default 30 s
    const pub = fixture();
    const { app, at } = await live(pub);

    try {
      writeFileSync(join(pub, 'early.txt'), 'early');
      await eventually(async () =>
        expect(await jsCalls(async () => void (await at('/static/early.txt')).text())).toBe(0),
      );
    } finally {
      await app.close();
    }
  });

  test('a file swapped for a symlink loses its native route within the guard interval', async () => {
    stubWatch(deaf); // no event, no settle rescan, no resync: only the guard can see it
    WATCH_TIMING.settleMs = 60_000;
    const pub = fixture();
    const { app, at } = await live(pub);

    try {
      expect(await (await at('/static/logo@2x.png')).text()).toBe('png');
      swapForSecret(pub, 'logo@2x.png');
      // Within eventually()'s 3 s: the guard runs every second; nothing else would for 30 s.
      await eventually(async () => {
        const res = await at('/static/logo@2x.png');

        expect(res.status).toBe(404);
        expect(await res.text()).not.toContain('secret');
      });
    } finally {
      await app.close();
    }
  });

  test('the guard keeps running: a swap after its first ticks is caught too', async () => {
    stubWatch(deaf);
    WATCH_TIMING.settleMs = 60_000;
    const pub = fixture(); // a small table: each pass fits in one slice
    const { app, at } = await live(pub);

    try {
      await Bun.sleep(REBUILD_TIMING.guardMs * 1.5);
      swapForSecret(pub, 'logo@2x.png');
      await eventually(async () => {
        const res = await at('/static/logo@2x.png');

        expect(res.status).toBe(404);
        expect(await res.text()).not.toContain('secret');
      });
    } finally {
      await app.close();
    }
  });

  test('the resync keeps running: a change after its first ticks is caught too', async () => {
    REBUILD_TIMING.resyncMs = 100;
    REBUILD_TIMING.guardMs = 60_000;
    stubWatch(deaf);
    WATCH_TIMING.settleMs = 60_000;
    const pub = fixture();
    const { app, at } = await live(pub);

    try {
      await Bun.sleep(350); // a few resyncs have run
      writeFileSync(join(pub, 'added.txt'), 'added');
      await eventually(async () => {
        expect(await jsCalls(async () => void (await at('/static/added.txt')).text())).toBe(0);
      }, 1500);
    } finally {
      await app.close();
    }
  });

  test('catches files added whose events were lost', async () => {
    // As when a file lands just after the watch starts, before the OS reports events.
    REBUILD_TIMING.resyncMs = 100;
    stubWatch(deaf);
    const pub = fixture();
    const { app, at } = await live(pub);

    try {
      writeFileSync(join(pub, 'added.txt'), 'added');
      writeFileSync(join(pub, 'docs', 'added.txt'), 'nested');
      await eventually(async () => {
        expect(await jsCalls(async () => void (await at('/static/added.txt')).text())).toBe(0);
        expect(await jsCalls(async () => void (await at('/static/docs/added.txt')).text())).toBe(0);
      }, 1500);
    } finally {
      await app.close();
    }
  });
});

describe('rebuild spacing', () => {
  test('one slow rebuild delays the next by at most about 2 s', async () => {
    const runs: number[] = [];
    let cost = 300;
    const scheduler = new RebuildScheduler(
      () => {
        runs.push(performance.now());
        const until = performance.now() + cost;

        while (performance.now() < until);

        cost = 1;
      },
      () => {},
    );

    try {
      scheduler.schedule();
      await Bun.sleep(100); // the slow one has run
      const spam = setInterval(() => scheduler.schedule(), 10);

      await Bun.sleep(2600);
      clearInterval(spam);
      expect(runs.length).toBeGreaterThanOrEqual(3);
      expect(runs[1]! - runs[0]!).toBeLessThan(2100);
      // Fast rebuilds bring the spacing back down to the debounce.
      expect(runs.at(-1)! - runs.at(-2)!).toBeLessThan(150);
    } finally {
      scheduler.close();
    }
  });
});

describe('the resync and a deleted directory', () => {
  test('a directory that is gone is not rebuilt on every resync', async () => {
    REBUILD_TIMING.resyncMs = 50;
    const pub = fixture();
    const { app, server, at } = await live(pub);

    try {
      rmSync(pub, { recursive: true, force: true });
      await eventually(async () => expect((await at('/static/app.js')).status).toBe(404));
      await Bun.sleep(150); // the rebuild for the deletion settles
      const reload = spyOn(server, 'reload');

      restore.push(() => reload.mockRestore());
      await Bun.sleep(600); // a dozen resyncs
      expect(reload.mock.calls.length).toBeLessThanOrEqual(1);
    } finally {
      await app.close();
    }
  });
});
