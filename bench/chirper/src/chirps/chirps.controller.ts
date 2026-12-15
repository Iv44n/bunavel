import { Controller, Get, NotFoundException, inject, type Ctx } from 'bunavel';
import { ChirpsService } from './chirps.service';
import { pageNumber, pagePath } from './paginator';

const JSON_HEADERS = { 'content-type': 'application/json' };

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { headers: JSON_HEADERS });
}

/** A route key: a positive integer that fits in a JS number, else undefined. */
function routeKey(value: string): number | undefined {
  if (!/^[0-9]{1,15}$/.test(value)) return undefined;

  const id = Number(value);

  return id > 0 ? id : undefined;
}

@Controller('/api/v1/chirps')
export class ChirpsController {
  private readonly chirps = inject(ChirpsService);

  @Get('/')
  async index(ctx: Ctx<'/'>) {
    const url = new URL(ctx.req.url);
    const page = pageNumber(url.searchParams.get('page'));

    return json(await this.chirps.feed(page, pagePath(url)));
  }

  @Get('/:chirp')
  async show(ctx: Ctx<'/:chirp'>) {
    const id = routeKey(ctx.params.chirp);
    const chirp = id === undefined ? undefined : await this.chirps.find(id);

    if (!chirp) throw new NotFoundException();

    return json(chirp);
  }
}
