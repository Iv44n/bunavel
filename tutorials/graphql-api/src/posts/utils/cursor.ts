import { z } from 'zod';

/** Where a page ends: the last post's publish time and id, the feed's sort key. */
export interface FeedCursor {
  publishedAt: Date;
  id: number;
}

/** An opaque string for clients: base64url of `<epoch ms>:<id>`. */
export function encodeCursor(cursor: FeedCursor): string {
  return Buffer.from(`${cursor.publishedAt.getTime()}:${cursor.id}`).toString('base64url');
}

export function decodeCursor(value: string): FeedCursor | undefined {
  const match = /^(\d{1,15}):(\d{1,9})$/.exec(Buffer.from(value, 'base64url').toString());

  if (!match) return undefined;

  return { publishedAt: new Date(Number(match[1])), id: Number(match[2]) };
}

/** Validates the `after` argument: a cursor this API handed out, or nothing. */
export const AfterSchema = z
  .string()
  .nullish()
  .transform((value, ctx) => {
    if (value == null) return undefined;

    const cursor = decodeCursor(value);

    if (!cursor) ctx.addIssue({ code: 'custom', message: 'Not a cursor from this API' });

    return cursor;
  });
