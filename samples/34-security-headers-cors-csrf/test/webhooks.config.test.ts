import { expect, test } from 'bun:test';
import { webhookSecret } from '../src/webhooks/webhooks.config';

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

test('production refuses to start without WEBHOOK_SECRET', () => {
  withEnv({ NODE_ENV: 'production', WEBHOOK_SECRET: undefined }, () => {
    expect(() => webhookSecret()).toThrow('WEBHOOK_SECRET must be set in production');
  });
  withEnv({ NODE_ENV: 'production', WEBHOOK_SECRET: 'whsec_live' }, () => {
    expect(webhookSecret()).toBe('whsec_live');
  });
});

test('outside production, a development secret fills in', () => {
  withEnv({ NODE_ENV: 'development', WEBHOOK_SECRET: undefined }, () => {
    expect(webhookSecret()).toStartWith('dev-only-');
  });
});
