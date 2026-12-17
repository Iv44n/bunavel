# @bunavel/openapi

> An internal part of [`bunavel`](../bunavel/README.md), not published on its own: install `bunavel` and import this module from the `bunavel` entry named below.

OpenAPI 3.1 documents generated from bunavel routes and their Standard Schemas, with a docs UI.

## Install

```sh
bun add bunavel
```

`bunavel` re-exports it as `bunavel/openapi`.

## Example

```ts
import { Bunavel, Controller, Get, type Ctx } from 'bunavel';
import { ApiOkResponse, OpenApiModule } from 'bunavel/openapi';
import { z } from 'zod';
import { AppModule } from './app.module';

export const Cat = z.object({ id: z.string(), name: z.string() }).meta({ id: 'Cat' });
export const CatParams = z.object({ id: z.uuid().describe('Cat id') });

@Controller('/cats')
export class CatsController {
  @Get('/:id', { params: CatParams })
  @ApiOkResponse({ type: Cat })
  find(ctx: Ctx<'/:id', { params: typeof CatParams }>) {
    return { id: ctx.params.id, name: 'Tom' };
  }
}

const app = await Bunavel.create(AppModule);

OpenApiModule.setup(app, {
  info: { title: 'Cats', version: '1.0.0' },
});

await app.listen(3000);
```

## Documentation

- [/docs/openapi/introduction](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/openapi/introduction.mdx)

## License

MIT
