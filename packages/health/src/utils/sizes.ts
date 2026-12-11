import type { ByteSize } from '../health.types';

const UNITS: Record<string, number> = {
  b: 1,
  kb: 1024,
  mb: 1024 ** 2,
  gb: 1024 ** 3,
  tb: 1024 ** 4,
};

/** @internal */
export function parseBytes(where: string, value: ByteSize): number {
  if (typeof value === 'number') {
    if (Number.isFinite(value) && value >= 0) return value;
  } else if (typeof value === 'string') {
    const m = /^\s*(\d+(?:\.\d+)?)\s*([kmgt]?b)\s*$/i.exec(value);

    if (m) return Math.round(Number(m[1]) * UNITS[m[2]!.toLowerCase()]!);
  }

  throw new Error(`${where}: expected a byte count or a size like '150mb', got ${String(value)}`);
}

/** @internal `1572864` → `'1.5MB'`. */
export function formatBytes(bytes: number): string {
  for (const unit of ['TB', 'GB', 'MB', 'KB'] as const) {
    const size = UNITS[unit.toLowerCase()]!;

    if (bytes >= size) return `${+(bytes / size).toFixed(1)}${unit}`;
  }

  return `${bytes}B`;
}
