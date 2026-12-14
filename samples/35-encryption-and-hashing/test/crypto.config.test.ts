import { expect, test } from 'bun:test';
import { encryptionOptions } from '../src/crypto.config';

const KEYS = '2027:quvMff+mCw38KqFXmhNlW2wnrHcsBSzAjqt1W25w4wE=';

test('production refuses to start without APP_KEYS or INDEX_SECRET', () => {
  expect(() => encryptionOptions({ NODE_ENV: 'production' })).toThrow(
    'APP_KEYS must be set in production',
  );
  expect(() => encryptionOptions({ NODE_ENV: 'production', APP_KEYS: KEYS })).toThrow(
    'INDEX_SECRET must be set in production',
  );

  const options = encryptionOptions({
    NODE_ENV: 'production',
    APP_KEYS: KEYS,
    INDEX_SECRET: 'i'.repeat(40),
  });

  expect(options.keys).toHaveLength(1);
});

test('outside production, development keys fill in', () => {
  expect(encryptionOptions({}).keys).toHaveLength(1);
});
