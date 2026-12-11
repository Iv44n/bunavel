import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

/*
 * The Drizzle suites again, on drizzle-orm v1 in a scratch install (slow: it runs
 * `bun install`). Opt in with TEST_DRIZZLE_V1=1; TEST_PG_URL and TEST_MYSQL_URL pass through.
 */
describe.skipIf(!process.env.TEST_DRIZZLE_V1)('Drizzle suites on drizzle-orm v1', () => {
  test('test/drizzle*.test.ts pass', async () => {
    const proc = Bun.spawn(['bun', resolve(import.meta.dir, 'fixtures/drizzle-v1.ts')], {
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
    expect(out).toMatch(/drizzle-orm 1\./);
  }, 300_000);
});
