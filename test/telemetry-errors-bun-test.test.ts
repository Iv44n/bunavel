// Under `bun test`, Bun's runner reports an uncaught exception or unhandled rejection
// itself and doesn't dispatch the process error events: bunavel's listeners, which would
// take the exit, never run, and the runner prints its summary. This pins that behaviour.
import { expect, test } from 'bun:test';

test('an error escaping a test with a telemetry app open: the runner still reports', async () => {
  const proc = Bun.spawn(['bun', 'test', './fixtures/unhandled-under-bun-test.ts'], {
    cwd: import.meta.dir,
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, BUN_OPTIONS: '' },
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const output = `${stdout}\n${stderr}`;

  expect(output).toContain('error: escaped under bun test');
  expect(output).toContain('rejected under bun test');
  expect(output).toMatch(/ 1 pass\n 2 fail/);
  expect(output).toMatch(/Ran 3 tests across 1 file/);
  expect(code).toBe(1);
}, 30_000);
