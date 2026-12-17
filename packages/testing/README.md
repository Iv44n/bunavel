# @bunavel/testing

> An internal part of [`bunavel`](../bunavel/README.md), not published on its own: install `bunavel` and import this module from the `bunavel` entry named below.

Testing modules with provider overrides, auto-mocking and scoped resolve, plus a fetch-native request helper.

## Install

```sh
bun add -d bunavel
```

`bunavel` re-exports it as `bunavel/testing`.

## Example

```ts
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { Test, request, type TestingModule } from 'bunavel/testing';
import { CatsModule } from './cats.module';
import { CatsService } from './cats.service';

describe('CatsController', () => {
  let app: TestingModule;

  beforeAll(async () => {
    app = await Test.createTestingModule(CatsModule)
      .overrideProvider(CatsService)
      .useValue({ findAll: () => [{ name: 'Tom' }] } as unknown as CatsService)
      .compile();
  });

  afterAll(() => app.close());

  test('GET /cats', async () => {
    await request(app)
      .get('/cats')
      .expect(200, [{ name: 'Tom' }]);
  });
});
```

## Documentation

- [/docs/fundamentals/testing](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/fundamentals/testing.mdx)

## License

MIT
