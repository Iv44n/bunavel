// A returned Bun.file() that can't be read: 404 when it doesn't exist, 403 when it may not be
// read, served (Bun.serve, Bun 1.5) and through app.handle() alike.
import { afterAll, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bunavel, Controller, Get, Module, type Ctx } from 'bunavel';
import { listenLocal } from './fixtures/listen';

const dir = mkdtempSync(join(tmpdir(), 'bunavel-file-errors-'));

writeFileSync(join(dir, 'ok.txt'), 'hello');
mkdirSync(join(dir, 'folder'));
writeFileSync(join(dir, 'secret.txt'), 'secret');
chmodSync(join(dir, 'secret.txt'), 0o000);

afterAll(() => rmSync(dir, { recursive: true, force: true }));

@Controller('/files')
class Files {
  @Get('/:name')
  file(ctx: Ctx<'/:name'>) {
    return Bun.file(join(dir, ctx.params.name));
  }

  @Get('/header/:name')
  withHeader(ctx: Ctx<'/header/:name'>) {
    ctx.header('x-kind', 'file');

    return Bun.file(join(dir, ctx.params.name));
  }
}

@Module({ controllers: [Files] })
class AppModule {}

// Root can read a 0o000 file.
const canDenyRead = process.getuid?.() !== 0;

describe('a returned Bun.file() that cannot be read', () => {
  const cases: [string, number][] = [
    ['ok.txt', 200],
    ['missing.txt', 404],
    ['folder', 404],
    ...(canDenyRead ? ([['secret.txt', 403]] as [string, number][]) : []),
  ];

  test('served and app.handle() answer the same status', async () => {
    const served = await Bunavel.create(AppModule);
    const server = await listenLocal(served);
    const inProcess = await Bunavel.create(AppModule);

    try {
      for (const prefix of ['/files/', '/files/header/'])
        for (const [name, status] of cases)
          for (const method of ['GET', 'HEAD']) {
            const real = await fetch(new URL(prefix + name, server.url), { method });
            const mine = await inProcess.handle(
              new Request(`http://localhost${prefix}${name}`, { method }),
            );

            expect({ path: prefix + name, method, real: real.status }).toEqual({
              path: prefix + name,
              method,
              real: status,
            });
            expect({ path: prefix + name, method, mine: mine.status }).toEqual({
              path: prefix + name,
              method,
              mine: status,
            });

            if (method === 'GET' && status !== 200)
              expect(await mine.json()).toEqual(await real.json());
            else if (method === 'GET') expect(await mine.text()).toBe('hello');
            else await real.arrayBuffer();
          }
    } finally {
      await served.close();
      await inProcess.close();
    }
  });
});
