// bunavel refuses to start on a Bun older than it needs.
import { expect, test } from 'bun:test';
import { MIN_BUN, requireBun } from '../packages/http/src/utils/require-bun';

test('an older Bun is refused with what to do; this one and newer ones pass', () => {
  expect(MIN_BUN).toBe('1.5.0');
  expect(() => requireBun('1.4.5')).toThrow(
    'bunavel needs Bun 1.5.0 or later, and this is Bun 1.4.5. Upgrade with `bun upgrade`.',
  );
  expect(() => requireBun('1.5.0-canary.1')).toThrow('this is Bun 1.5.0-canary.1');

  for (const ok of [Bun.version, '1.5.0', '1.5.1', '2.0.0'])
    expect(() => requireBun(ok)).not.toThrow();
});
