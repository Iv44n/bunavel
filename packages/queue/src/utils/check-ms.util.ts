export function checkMs(name: string, value: unknown): void {
  if (typeof value !== 'number' || Number.isNaN(value) || value < 0)
    throw new Error(`QueueModule: ${name} must be a number of ms >= 0, got ${String(value)}`);
}
