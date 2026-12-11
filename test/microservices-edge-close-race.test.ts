// close() racing listen(), over every transport this run can exercise: closed at 0, 1, 3 and
// 10 ms into listen(), a server answers nothing afterwards and leaves nothing open (the
// process exits by itself). Each transport runs in a child process (test/fixtures/close-race.ts).
import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { TRANSPORTS } from './fixtures/microservices-edge';

describe('close() while listen() is starting', () => {
  test.each(TRANSPORTS)(
    '%s: nothing answers afterwards, and the process exits',
    async (name) => {
      const child = Bun.spawn(['bun', join(import.meta.dir, 'fixtures/close-race.ts'), name], {
        stdout: 'pipe',
        stderr: 'pipe',
        env: process.env,
      });
      const timer = setTimeout(() => child.kill(), 10000);
      const code = await child.exited;

      clearTimeout(timer);
      const out = await new Response(child.stdout).text();
      const err = await new Response(child.stderr).text();

      expect({ code, err: code === 0 ? '' : err }).toEqual({ code: 0, err: '' });
      const runs = out
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { delay: number; listen: string; answered: boolean });

      expect(runs.map((r) => r.delay)).toEqual([0, 1, 3, 10]);

      // listen() finished first, or was stopped by the close (the transport's own error, or the
      // server's for a transport that had finished starting).
      for (const run of runs) expect(run.listen).toMatch(/^(resolved|rejected: .*(clos|shut))/i);

      expect(runs.filter((r) => r.answered)).toEqual([]);
    },
    15000,
  );
});
