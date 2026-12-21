import { Controller, Get, NotFoundException, Post, Sse, UploadedFile, type Ctx } from 'bunavel';
import { z } from 'zod';

const Avatar = { avatar: UploadedFile() };
const Public = z.object({ id: z.number() });
const Tenant = z.object({ 'x-tenant': z.enum(['acme', 'globex']) });
/** A response map: the 200 body, and what a 404 sends (documented; thrown errors go as they are). */
const ItemResponses = {
  200: z.object({ id: z.string() }),
  404: z.object({ statusCode: z.literal(404), message: z.string(), id: z.string() }),
};

interface Maybe {
  a: number;
  note: string | undefined;
}

/** Routes with no schemas, rest params, multipart, a raw Response and an SSE stream. */
@Controller('misc')
export class MiscController {
  @Get('/health')
  health() {
    return { ok: true as const, at: new Date(), check: () => 1 };
  }

  @Get('/echo/:word')
  echo(ctx: Ctx<'/echo/:word'>) {
    return { word: ctx.params.word };
  }

  @Get('/range/:from-:to')
  range(ctx: Ctx<'/range/:from-:to'>) {
    return { to: ctx.params.to };
  }

  @Get('/files/*path')
  file(ctx: Ctx<'/files/*path'>) {
    return { path: new URL(ctx.req.url).pathname };
  }

  @Post('/avatar', { files: Avatar })
  avatar(ctx: Ctx<'/avatar', { files: typeof Avatar }>) {
    return { size: ctx.files.avatar.size };
  }

  @Get('/raw')
  raw() {
    return new Response('plain', { headers: { 'content-type': 'text/plain' } });
  }

  /** null is sent as an empty answer; note may be missing from the JSON. */
  @Get('/maybe/:on')
  maybe(ctx: Ctx<'/maybe/:on'>): Maybe | null {
    return ctx.params.on === 'yes' ? { a: 1, note: undefined } : null;
  }

  /** The response schema strips secret; naming it in Ctx types the client by its output. */
  @Get('/public', { response: Public })
  public(_ctx: Ctx<'/public', { response: typeof Public }>) {
    return { id: 1, secret: 'x' };
  }

  /** A headers schema named in Ctx types the call's headers. */
  @Get('/tenant', { headers: Tenant })
  tenant(ctx: Ctx<'/tenant', { headers: typeof Tenant }>) {
    return { tenant: ctx.headers.get('x-tenant') };
  }

  @Get('/item/:id', { response: ItemResponses })
  item(ctx: Ctx<'/item/:id', { response: typeof ItemResponses }>) {
    if (ctx.params.id !== 'a')
      throw new NotFoundException({ message: 'No such item', id: ctx.params.id });

    return { id: 'a' };
  }

  /** An empty string is an empty text/plain answer: the client reads it as ''. */
  @Get('/empty')
  empty(): string {
    return '';
  }

  @Post('/text')
  async text(ctx: Ctx<'/text'>) {
    return { got: await ctx.req.text(), type: ctx.headers.get('content-type') };
  }

  /** Private: the map lists it, but its types can't be read, so it is untyped. */
  @Get('/hidden')
  private hidden() {
    return 1;
  }

  @Sse('/ticks')
  async *ticks() {
    yield { data: 1 };
  }
}
