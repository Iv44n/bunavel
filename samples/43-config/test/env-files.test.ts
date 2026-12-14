import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/*
 * Bun loads .env files from the working directory before the app starts. These tests run the
 * sample's scripts in a temp directory holding .env files, with none of the variables set in the
 * environment (real variables win over the files).
 */
const src = join(import.meta.dir, '../src');
let dir: string;

/** PATH and HOME only, plus what the test passes. */
function run(script: string, env: Record<string, string>) {
  return Bun.spawn([process.execPath, join(src, script)], {
    cwd: dir,
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  });
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sample-43-config-'));
  await Bun.write(
    join(dir, '.env'),
    [
      'PORT=0',
      'APP_NAME=Cats from .env',
      'API_KEY=dev-key-12345',
      'DATABASE_URL=postgres://localhost/cats',
      'MAIL_FROM=noreply@example.com',
    ].join('\n'),
  );
  // Loaded after .env when NODE_ENV=production, so its values win.
  await Bun.write(join(dir, '.env.production'), 'APP_NAME=Cats from .env.production\n');
});

afterAll(() => rm(dir, { recursive: true, force: true }));

describe('.env files', () => {
  test('.env.<NODE_ENV> overrides .env', async () => {
    const proc = run('main.ts', { NODE_ENV: 'production' });
    let output = '';

    try {
      const reader = proc.stdout.getReader();

      // Read until the startup line, then stop the server.
      while (!output.includes('listening')) {
        const { value, done } = await reader.read();

        if (done) break;

        output += new TextDecoder().decode(value);
      }
    } finally {
      proc.kill();
      await proc.exited;
    }

    expect(output).toContain('Cats from .env.production (production) listening on');
  });

  test('check-config passes with the files, and fails without API_KEY', async () => {
    const ok = run('check-config.ts', {});

    expect(await ok.exited).toBe(0);
    expect(await new Response(ok.stdout).text()).toContain(
      'AppConfig: ok (PORT, NODE_ENV, APP_NAME, API_KEY, FEATURES)',
    );

    // An empty variable in the environment wins over the file's value.
    const bad = run('check-config.ts', { API_KEY: '' });

    expect(await bad.exited).toBe(1);
    expect(await new Response(bad.stderr).text()).toContain(
      'Invalid configuration for AppConfig:\n  API_KEY: Too small',
    );
  });
});
