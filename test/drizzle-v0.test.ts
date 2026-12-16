import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

/*
 * The Drizzle suites again, on drizzle-orm 0.45 in a scratch install (slow: it runs
 * `bun install`). Opt in with TEST_DRIZZLE_V0=1; TEST_PG_URL and TEST_MYSQL_URL pass through.
 */
describe.skipIf(!process.env.TEST_DRIZZLE_V0)('Drizzle suites on drizzle-orm 0.45', () => {
  test('test/drizzle*.test.ts pass', async () => {
    const proc = Bun.spawn(['bun', resolve(import.meta.dir, 'fixtures/drizzle-v0.ts')], {
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 290_000, // under the test's own timeout, so a hang fails instead of leaking
    });
    const [out, err, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);

    if (code !== 0) console.error(out, err);

    expect(code).toBe(0);
    expect(out).toMatch(/drizzle-orm 0\./);
  }, 300_000);
});
