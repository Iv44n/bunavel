import { Controller, Get, type Ctx } from 'bunavel';

/** Who the token belongs to: a quick way for a client to check its token. */
@Controller('/me')
export class MeController {
  @Get('/')
  me(ctx: Ctx<'/'>) {
    return { id: ctx.user!.id };
  }
}
