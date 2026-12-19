import { describe, expect, test } from 'bun:test';
import { loadConfig } from '../src/config/app-config';

// loadConfig takes the environment as an argument, so these tests never touch process.env.
describe('loadConfig', () => {
  test('development defaults: local storage, a dev secret, 10 MB quotas', () => {
    const config = loadConfig({});

    expect(config.storage).toEqual({ driver: 'local', root: 'data/files' });
    expect(config.publicUrl).toBe('http://localhost:3000');
    expect(config.quotaBytes).toBe(10 * 1024 * 1024);
    expect(config.trustProxy).toBe(0);
  });

  test('PUBLIC_URL loses its trailing slashes, so links never get an empty segment', () => {
    expect(loadConfig({ PUBLIC_URL: 'https://files.example.com/' }).publicUrl).toBe(
      'https://files.example.com',
    );
    expect(loadConfig({ PUBLIC_URL: 'https://example.com/app//' }).publicUrl).toBe(
      'https://example.com/app',
    );
  });

  test('production refuses to start without APP_SECRET and PUBLIC_URL', () => {
    expect(() => loadConfig({ NODE_ENV: 'production' })).toThrow('APP_SECRET must be set');
    expect(() => loadConfig({ NODE_ENV: 'production', APP_SECRET: 'p'.repeat(40) })).toThrow(
      'PUBLIC_URL must be set',
    );
  });

  test('the placeholder secret from .env.example is refused', async () => {
    const example = await Bun.file(`${import.meta.dir}/../.env.example`).text();
    const secret = /^APP_SECRET=(.*)$/m.exec(example)?.[1];

    expect(() => loadConfig({ APP_SECRET: secret })).toThrow('at least 32 characters');
  });

  test('S3 storage reads Bun’s S3 variables', () => {
    const config = loadConfig({
      STORAGE_DRIVER: 's3',
      S3_BUCKET: 'uploads',
      S3_ENDPOINT: 'http://localhost:9000',
    });

    expect(config.storage).toMatchObject({
      driver: 's3',
      s3: { bucket: 'uploads', endpoint: 'http://localhost:9000' },
    });
  });

  test('bad values fail at startup', () => {
    expect(() => loadConfig({ STORAGE_DRIVER: 'ftp' })).toThrow('STORAGE_DRIVER');
    expect(() => loadConfig({ QUOTA_BYTES: 'lots' })).toThrow('QUOTA_BYTES');
    expect(() => loadConfig({ TRUST_PROXY: '-1' })).toThrow('TRUST_PROXY');
  });
});
