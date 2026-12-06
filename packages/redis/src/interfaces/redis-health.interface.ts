export type RedisHealth = {
  name: string;
  status: 'up' | 'down';
  latencyMs?: number;
  error?: string;
};
