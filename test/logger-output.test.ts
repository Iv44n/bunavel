// The logger's output: batching, a slow or failing destination (bounded memory, drops
// counted and reported), files, and nothing lost on close(), process.exit() or fatal.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'bun:test';
import { Bunavel, Module } from 'bunavel';
import { Logger, LoggerModule } from 'bunavel/logger';

const dir = mkdtempSync(join(tmpdir(), 'bunavel-logger-'));

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('batching', () => {
  test('lines are written together after flushInterval, or at once past size', async () => {
    const writes: string[] = [];
    const logger = Logger.create({
      format: 'json',
      buffer: { flushInterval: 20, size: 10_000 },
      destination: { write: (c: string) => void writes.push(c) },
    });

    logger.info('a');
    logger.info('b');
    expect(writes).toHaveLength(0);
    await Bun.sleep(40);
    expect(writes).toHaveLength(1);
    expect(writes[0]!.split('\n').filter(Boolean)).toHaveLength(2);
    logger.info('x'.repeat(10_000));
    expect(writes).toHaveLength(2);
  });
});

describe('a slow destination', () => {
  test('memory stays bounded: lines past maxBuffered are dropped, counted and reported', async () => {
    const writes: string[] = [];
    let release!: () => void;
    let slow = true;
    const logger = Logger.create({
      format: 'json',
      buffer: { size: 1, maxBuffered: 2_000, flushInterval: 5 },
      destination: {
        write: (c: string) => {
          writes.push(c);

          return slow ? new Promise<number>((r) => (release = () => r(c.length))) : c.length;
        },
      },
    });

    logger.info('first'); // pending from here on

    for (let i = 0; i < 200; i++) logger.info(`line ${i}`, { pad: 'p'.repeat(50) });

    expect(writes).toHaveLength(1);
    const dropped = logger.stats.dropped;

    expect(dropped).toBeGreaterThan(150);
    slow = false;
    release();
    await logger.flush();
    const text = writes.join('');

    expect(text).toContain(
      `"msg":"logger dropped ${dropped} line(s): the destination was too slow or failed"`,
    );
    expect(logger.stats.written).toBe(201 - dropped);
  });

  test('a destination that throws never throws into the app', async () => {
    const logger = Logger.create({
      buffer: false,
      destination: {
        write() {
          throw new Error('EPIPE');
        },
      },
    });

    expect(() => logger.error('boom')).not.toThrow();
    await logger.flush();
    expect(logger.stats.dropped).toBe(1);
  });
});

describe('files', () => {
  test('{ path } appends; the app closing flushes everything', async () => {
    const path = join(dir, 'app.log');

    @Module({
      imports: [
        LoggerModule.forRoot({
          format: 'json',
          destination: { path },
          buffer: { flushInterval: 10_000 },
        }),
      ],
    })
    class AppModule {}
    const app = await Bunavel.create(AppModule);
    const logger = app.get(Logger);

    for (let i = 0; i < 1000; i++) logger.info(`line ${i}`);

    await app.close();
    const lines = readFileSync(path, 'utf8').trim().split('\n');

    expect(lines).toHaveLength(1000);
    expect(JSON.parse(lines[999]!).msg).toBe('line 999');
  });
});

describe('process exit', () => {
  const script = (body: string) =>
    `import { Logger } from 'bunavel/logger';
     const logger = Logger.create({ format: 'json', buffer: { flushInterval: 60_000, size: 1e9 } });
     ${body}`;

  async function run(body: string) {
    const file = join(import.meta.dir, `.exit-${Bun.randomUUIDv7()}.ts`);

    await Bun.write(file, script(body));

    try {
      const proc = Bun.spawn(['bun', file], { stdout: 'pipe', stderr: 'pipe' });
      const out = await new Response(proc.stdout).text();

      await proc.exited;

      return out.trim().split('\n').filter(Boolean);
    } finally {
      rmSync(file, { force: true });
    }
  }

  test('process.exit() writes what was buffered', async () => {
    const lines = await run(`for (let i = 0; i < 500; i++) logger.info('l' + i); process.exit(0);`);

    expect(lines).toHaveLength(500);
  });

  test('fatal() flushes synchronously before a crash', async () => {
    // SIGKILL gives no chance to flush later, and unlike abort() writes no core dump.
    const lines = await run(
      `logger.info('before'); logger.fatal('dying'); process.kill(process.pid, 'SIGKILL');`,
    );

    expect(lines.map((l) => JSON.parse(l).msg)).toEqual(['before', 'dying']);
  });
});
