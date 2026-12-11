// API versioning failures at boot (conflicting routes, versions without versioning, bad
// options) and what an unversioned app compiles to.
import { afterEach, describe, expect, test } from 'bun:test';
import { Controller, Get, VERSION_NEUTRAL, Version } from 'bunavel';
import { closeApps, make, Status, UsersV1 } from './fixtures/routing';

afterEach(closeApps);

describe('errors at boot', () => {
  test('the same path, method and version twice', async () => {
    @Controller('users')
    class Again {
      @Get(':id')
      @Version('2')
      find() {}
    }
    const uri = await make({ type: 'uri' }, [UsersV1, Again]);

    await expect(uri.init()).rejects.toThrow(/Duplicate route GET \/v2\/users\/:id version '2'/);
    const byHeader = await make({ type: 'header', header: 'x-v' }, [UsersV1, Again]);

    await expect(byHeader.init()).rejects.toThrow(
      /Duplicate route GET \/users\/:id version '2' \(in Again.find, already served by UsersV1.findV2\)/,
    );
  });

  test('two neutral handlers on one path', async () => {
    @Controller('a')
    class A {
      @Get()
      one() {}
    }
    @Controller('a')
    class B {
      @Get()
      @Version(VERSION_NEUTRAL)
      two() {}
    }
    const app = await make({ type: 'header', header: 'x-v' }, [A, B]);

    await expect(app.init()).rejects.toThrow(
      /Duplicate route GET \/a \(unversioned or VERSION_NEUTRAL\)/,
    );
  });

  test('a version without versioning enabled', async () => {
    const app = await make(undefined, [UsersV1]);

    await expect(app.init()).rejects.toThrow(
      /UsersV1.find declares a version, but versioning is off/,
    );
  });

  test('bad options and bad versions', async () => {
    const app = await make(undefined, [Status]);

    expect(() => app.enableVersioning({ type: 'header' } as never)).toThrow(
      /header must be a header name/,
    );
    expect(() => app.enableVersioning({ type: 'nope' } as never)).toThrow(/type must be 'uri'/);
    expect(() => app.enableVersioning({ type: 'custom' } as never)).toThrow(
      /extractor must be a function/,
    );
    expect(() => Version('a/b')).toThrow(/version 'a\/b' must be VERSION_NEUTRAL or text/);
    expect(() => Version([])).toThrow(/the version list is empty/);
    expect(() => Controller({ path: 'x', version: '' })).toThrow(/@Controller\(\): version ''/);
    await app.init();
    expect(() => app.enableVersioning({ type: 'uri' })).toThrow(
      /enableVersioning\(\) must be called before listen\(\), init\(\) or handle\(\)/,
    );
  });
});

describe('unversioned apps', () => {
  test('routes are compiled exactly as before (no dispatcher, no extra paths)', async () => {
    const app = await make(undefined, [Status]);
    const table = app.routes();

    expect(Object.keys(table)).toEqual(['/status']);
    expect(app.routeDefinitions()[0]!.version).toBeUndefined();
  });
});
