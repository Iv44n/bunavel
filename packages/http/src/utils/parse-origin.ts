/** Normalized `scheme://host[:port]`, or undefined for `null`/garbage (which then never matches). */
export function parseOrigin(value: string): string | undefined {
  try {
    const origin = new URL(value).origin;

    return origin === 'null' ? undefined : origin;
  } catch {
    return undefined;
  }
}
