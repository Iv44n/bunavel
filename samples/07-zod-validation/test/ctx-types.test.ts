// Compile-time checks: `bunx tsc --noEmit` fails if a @ts-expect-error below stops erroring,
// that is, if a handler's Ctx type could drift from its route's schemas unnoticed.
import { expect, test } from 'bun:test';
import { Controller, Get, Post, type Ctx } from 'bunavel';
import { z } from 'zod';

const Body = z.object({ name: z.string() });
const Other = z.object({ title: z.string() });

@Controller('checks')
class Checks {
  @Post('/', { body: Body })
  ok(ctx: Ctx<'/', { body: typeof Body }>) {
    const name: string = ctx.body.name;

    return name;
  }

  // @ts-expect-error the Ctx names a different body schema than the decorator
  @Post('/other', { body: Body })
  wrongSchema(ctx: Ctx<'/other', { body: typeof Other }>) {
    return ctx.body.title;
  }

  // @ts-expect-error the path parameter is :id in the route but :slug in Ctx
  @Get('/:id')
  wrongParam(ctx: Ctx<'/:slug'>) {
    return ctx.params.slug;
  }
}

test('the checks above are compile-time only', () => {
  expect(Checks).toBeFunction();
});
