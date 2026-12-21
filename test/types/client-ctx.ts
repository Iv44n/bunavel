// Typechecked by tsconfig.types.json: Ctx's type-only '~schemas' (read by bunavel/client) leaves
// the route decorators' check as it was. These handlers name fewer or other schema types than
// their routes, with the same outputs, and must keep compiling.
import { Get, Post, Sse, type Ctx } from 'bunavel';
import { z } from 'zod';

const Body = z.object({ name: z.string() });
const StrictBody = z.strictObject({ name: z.string() });
const IdParams = z.object({ id: z.string() });

export class Handlers {
  @Get('/:id', { params: IdParams })
  params(ctx: Ctx<'/:id'>) {
    return ctx.params.id;
  }

  @Post('/', { body: z.unknown() })
  unknownBody(ctx: Ctx<'/'>) {
    return ctx.body;
  }

  @Post('/typed', { body: Body })
  zodType(ctx: Ctx<'/typed', { body: z.ZodType<{ name: string }> }>) {
    return ctx.body;
  }

  @Post('/other', { body: Body })
  otherSchema(ctx: Ctx<'/other', { body: typeof StrictBody }>) {
    return ctx.body;
  }

  @Get('/public', { response: Body })
  response(ctx: Ctx<'/public', { response: typeof Body }>) {
    return { name: String(ctx.query.q) };
  }

  // An untyped ctx is never checked.
  @Get('/any')
  // oxlint-disable-next-line no-explicit-any
  untyped(ctx: any) {
    return ctx;
  }

  @Sse('/stream')
  // oxlint-disable-next-line no-explicit-any
  async *stream(_ctx: any) {
    yield 1;
  }

  // @ts-expect-error a response schema in Ctx must be the route's
  @Get('/other-response', { response: Body })
  otherResponse(_ctx: Ctx<'/other-response', { response: typeof IdParams }>) {
    return { id: '1' };
  }

  // @ts-expect-error a route without a response schema can't have one named in Ctx
  @Get('/no-response')
  noResponse(_ctx: Ctx<'/no-response', { response: typeof IdParams }>) {
    return { id: '1' };
  }

  // @ts-expect-error a headers schema in Ctx must be the route's
  @Get('/other-headers', { headers: Body })
  otherHeaders(_ctx: Ctx<'/other-headers', { headers: typeof IdParams }>) {
    return 1;
  }

  @Get('/same-headers', { headers: IdParams })
  sameHeaders(_ctx: Ctx<'/same-headers', { headers: typeof IdParams }>) {
    return 1;
  }

  // @ts-expect-error a Ctx whose body output differs from the route's is still refused
  @Post('/wider', { body: Body })
  wider(ctx: Ctx<'/wider', { body: typeof IdParams }>) {
    return ctx.body;
  }
}
