import { Controller, Get, type Ctx } from 'bunavel';
import { i18n } from 'bunavel/i18n';
import { GreetingQuery } from './dto/greeting.dto';

@Controller('/greeting')
export class GreetingController {
  // i18n(ctx) translates into this request's language, without injecting anything.
  @Get('/', { query: GreetingQuery })
  greet(ctx: Ctx<'/', { query: typeof GreetingQuery }>) {
    const translator = i18n(ctx);

    return {
      lang: translator.lang,
      message: translator.t('greeting', { args: { name: ctx.query.name } }),
    };
  }
}
