export function describe(value: unknown): string {
  if (value === null) return 'null';

  if (Array.isArray(value)) return 'an array';

  return typeof value === 'object' ? 'an object' : `${typeof value} ${String(value)}`;
}
