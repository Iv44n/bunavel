import {
  Bunavel,
  Controller,
  csrfField,
  csrfToken,
  Get,
  Module,
  Post,
  SkipCsrf,
  type Application,
  type CsrfOptions,
  type Ctx,
} from 'bunavel';

/** Shared by the CSRF tests. */
export const reason = async (r: Response) => ((await r.json()) as { reason: string }).reason;
export const SECRET = 'a-test-secret-of-32-characters!!';

@Controller('/f')
export class Forms {
  @Get('/form')
  form(ctx: Ctx<'/form'>) {
    ctx.header('content-type', 'text/html');

    return `<form method="post">${csrfField(ctx)}</form>`;
  }
  @Get('/token')
  token(ctx: Ctx<'/token'>) {
    return { token: csrfToken(ctx) };
  }
  @Post('/save')
  async save(ctx: Ctx<'/save'>) {
    return { saved: true, body: await ctx.readBody() };
  }
  @SkipCsrf()
  @Post('/webhook')
  webhook() {
    return 'hook';
  }
}

@SkipCsrf()
@Controller('/open')
export class Open {
  @Post('/')
  open() {
    return 'open';
  }
  @SkipCsrf(false)
  @Post('/checked')
  checked() {
    return 'checked';
  }
}

export async function app(options?: CsrfOptions): Promise<Application> {
  @Module({ controllers: [Forms, Open] })
  class M {}
  const a = await Bunavel.create(M);

  return a.useCsrf(options);
}

export const post = (
  a: Application,
  path: string,
  headers: Record<string, string> = {},
  body?: string,
) =>
  a.handle(`http://app.test${path}`, {
    method: 'POST',
    headers: { host: 'app.test', ...headers },
    body,
  });
