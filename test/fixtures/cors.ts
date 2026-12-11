import {
  BadRequestException,
  Bunavel,
  Controller,
  Cors,
  Delete,
  Get,
  Module,
  Options,
  Post,
  type Application,
  type CorsOptions,
} from 'bunavel';

/** Shared by the CORS tests. */
export const APP = 'https://app.example.com';

@Controller('/api')
export class Api {
  @Get('/items')
  items() {
    return [1, 2];
  }
  @Post('/items')
  create() {
    throw new BadRequestException('nope');
  }
  @Cors({ origin: 'https://partner.example.com', credentials: true, maxAge: 60 })
  @Delete('/items/:id')
  remove() {
    return null;
  }
  @Get('/items/me')
  me() {
    return 'me';
  }
  @Cors(false)
  @Get('/private')
  hidden() {
    return 'private';
  }
  @Options('/custom')
  custom() {
    return new Response('custom options', { status: 200 });
  }
}

@Cors({ origin: true, exposedHeaders: ['x-total'] })
@Controller('/open')
export class Open {
  @Get('/')
  index() {
    return 'open';
  }
}

export async function app(
  options?: CorsOptions,
  setup?: (a: Application) => void,
): Promise<Application> {
  @Module({ controllers: [Api, Open] })
  class M {}
  const a = await Bunavel.create(M);

  a.onUnhandledError = () => {};

  setup?.(a);

  return a.enableCors(options);
}

export const preflight = (
  a: Application,
  path: string,
  origin = APP,
  method = 'POST',
  headers = '',
) =>
  a.handle(path, {
    method: 'OPTIONS',
    headers: {
      origin,
      'access-control-request-method': method,
      ...(headers && { 'access-control-request-headers': headers }),
    },
  });
