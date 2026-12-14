import { expect, test } from 'bun:test';
import { sessionConfig } from '../src/session.config';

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

test('production refuses to start without SESSION_SECRET', () => {
  withEnv({ NODE_ENV: 'production', SESSION_SECRET: undefined }, () => {
    expect(() => sessionConfig()).toThrow('SESSION_SECRET must be set in production');
  });
  withEnv({ NODE_ENV: 'production', SESSION_SECRET: 's'.repeat(40) }, () => {
    expect(sessionConfig().secrets).toEqual(['s'.repeat(40)]);
  });
});

test('outside production, a development secret fills in', () => {
  withEnv({ NODE_ENV: 'development', SESSION_SECRET: undefined }, () => {
    expect(sessionConfig().secrets[0]).toStartWith('dev-only-');
  });
});
