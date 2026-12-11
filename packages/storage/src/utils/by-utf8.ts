const utf8 = new TextEncoder();

/** S3 orders keys by UTF-8 bytes, not UTF-16 code units. */
export const byUtf8 = (a: string, b: string): number =>
  Buffer.compare(utf8.encode(a), utf8.encode(b));
