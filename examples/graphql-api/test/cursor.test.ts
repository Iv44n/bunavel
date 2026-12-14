import { describe, expect, test } from 'bun:test';
import { AfterSchema, decodeCursor, encodeCursor } from '../src/posts/utils/cursor';

// Pure functions: these always run, with or without a database.
describe('feed cursors', () => {
  test('a cursor decodes to the publish time and id it was made from', () => {
    const cursor = { publishedAt: new Date('2026-12-14T10:00:00.123Z'), id: 42 };

    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
  });

  test('strings that are not cursors decode to nothing', () => {
    expect(decodeCursor('hello')).toBeUndefined();
    expect(decodeCursor(Buffer.from('1:2:3').toString('base64url'))).toBeUndefined();
    expect(decodeCursor('')).toBeUndefined();
  });

  test('AfterSchema passes null through and refuses a forged cursor', async () => {
    expect(AfterSchema.parse(null)).toBeUndefined();
    expect(AfterSchema.safeParse('not-a-cursor').success).toBe(false);
  });
});
