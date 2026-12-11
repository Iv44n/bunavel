export function checkMs(where: string, value: unknown): number {
  if (typeof value !== 'number' || Number.isNaN(value) || value < 0)
    throw new TypeError(`${where} must be a number of ms >= 0, got ${String(value)}`);

  return value;
}
