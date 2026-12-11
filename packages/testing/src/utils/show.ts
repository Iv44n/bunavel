export function show(value: unknown): string {
  if (value instanceof RegExp) return String(value);

  return typeof value === 'string'
    ? JSON.stringify(value)
    : (JSON.stringify(value) ?? String(value));
}
