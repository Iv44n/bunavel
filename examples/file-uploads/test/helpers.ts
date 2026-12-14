import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bunavel } from 'bunavel';
import { AppModule, configureApp } from '../src/app.module';
import { Tokens } from '../src/auth/tokens.service';
import type { AppConfig } from '../src/config/app-config';

export const SECRET = 'test-secret-test-secret-test-secret-00';

/** A config for tests: an in-memory database and a temporary directory as the local disk. */
export function testConfig(root: string, overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    publicUrl: 'http://files.test',
    secret: SECRET,
    databasePath: ':memory:',
    storage: { driver: 'local', root },
    keyPrefix: '',
    quotaBytes: 1024,
    rateLimit: 1000,
    trustProxy: 0,
    ...overrides,
  };
}

/** The app on a fresh temporary directory; `close()` removes it again. */
export async function createTestApp(overrides: Partial<AppConfig> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'file-uploads-'));
  const app = configureApp(await Bunavel.create(AppModule.forRoot(testConfig(root, overrides))));

  await app.init();

  return {
    app,
    root,
    close: async () => {
      await app.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

/** The `Authorization` header for a user, as `bun run token` would issue it. */
export function bearer(userId: string, expiresInSeconds = 3600): string {
  const exp = Math.floor(Date.now() / 1000) + expiresInSeconds;

  return `Bearer ${new Tokens(SECRET).sign({ typ: 'user', sub: userId, exp })}`;
}

/** A multipart body with one file in the `file` field. */
export function upload(name: string, content: string | Uint8Array): FormData {
  const form = new FormData();

  form.append('file', new File([content], name));

  return form;
}
