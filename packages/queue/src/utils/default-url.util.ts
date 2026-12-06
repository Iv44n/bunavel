export function defaultUrl(): string {
  return process.env.REDIS_URL || process.env.VALKEY_URL || 'redis://localhost:6379';
}
