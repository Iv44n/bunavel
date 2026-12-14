import { expect, test } from 'bun:test';
import { authConfig } from '../src/auth/auth.config';

/** Runs `fn` with these environment variables (undefined removes one), then restores them. */
function withEnv(vars: Record<string, string | undefined>, fn: () => void): void {
  const saved = Object.fromEntries(Object.keys(vars).map((key) => [key, process.env[key]]));

  const apply = (values: Record<string, string | undefined>) => {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };

  apply(vars);

  try {
    fn();
  } finally {
    apply(saved);
  }
}

test('production refuses to start without the Better Auth secret and URL', () => {
  const prod = { NODE_ENV: 'production', BETTER_AUTH_URL: 'https://app.example.com' };

  withEnv({ ...prod, BETTER_AUTH_SECRET: undefined }, () => {
    expect(() => authConfig()).toThrow('BETTER_AUTH_SECRET must be set in production');
  });
  withEnv({ ...prod, BETTER_AUTH_URL: undefined, BETTER_AUTH_SECRET: 'x'.repeat(40) }, () => {
    expect(() => authConfig()).toThrow('BETTER_AUTH_URL must be set in production');
  });
  withEnv({ ...prod, BETTER_AUTH_SECRET: 'x'.repeat(40) }, () => {
    expect(authConfig().secret).toBe('x'.repeat(40));
  });
});

test('outside production, development defaults fill in', () => {
  withEnv({ NODE_ENV: 'development', BETTER_AUTH_SECRET: undefined }, () => {
    expect(authConfig().secret).toStartWith('dev-only-');
  });
});
