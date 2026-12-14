import { expect, test } from 'bun:test';
import { ExportLog } from '../src/exports/export-log';

// The fenced write on its own: a holder whose lease expired comes back with an older token.
test('a write with an older fencing token is refused', () => {
  const log = new ExportLog();
  const at = new Date().toISOString();

  expect(log.write({ instance: 'b', fencingToken: 42, at })).toBe(true);
  expect(log.write({ instance: 'a', fencingToken: 41, at })).toBe(false);
  expect(log.list().map((r) => r.instance)).toEqual(['b']);
});
