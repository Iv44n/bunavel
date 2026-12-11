import type { Size } from './upload.interface';

const UNITS: Record<string, number> = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3 };

/** `'2mb'` → 2097152. Numbers are bytes. */
export function parseSize(size: Size, where = 'size'): number {
  const match =
    typeof size === 'string' ? /^(\d+(?:\.\d+)?)\s*(b|kb|mb|gb)$/i.exec(size.trim()) : null;
  const bytes =
    typeof size === 'number'
      ? size
      : match
        ? Number(match[1]) * UNITS[match[2]!.toLowerCase()]!
        : NaN;

  if (!Number.isFinite(bytes) || bytes < 0)
    throw new TypeError(`${where}: invalid size '${String(size)}' (use bytes or '512kb', '2mb')`);

  return Math.floor(bytes);
}
