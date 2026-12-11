export function formatMs(ms: number): string {
  if (!Number.isFinite(ms)) return 'ever';

  if (ms < 1000) return `${Math.round(ms)}ms`;

  if (ms < 120_000) return `${Math.round(ms / 1000)}s`;

  return `${Math.round(ms / 60_000)}min`;
}
