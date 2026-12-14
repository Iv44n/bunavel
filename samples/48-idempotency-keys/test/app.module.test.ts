import { afterEach, expect, test } from 'bun:test';
import { AppModule } from '../src/app.module';

const savedNodeEnv = process.env.NODE_ENV;

afterEach(() => {
  if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = savedNodeEnv;
});

test('production refuses the per-process memory store', () => {
  process.env.NODE_ENV = 'production';
  expect(() => AppModule.forRoot()).toThrow('Set REDIS_URL in production');
  expect(() => AppModule.forRoot({ redisUrl: 'redis://localhost:6379' })).not.toThrow();
});
