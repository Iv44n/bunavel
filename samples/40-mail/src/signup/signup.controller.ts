import { Controller, Get, Post, inject, type Ctx } from 'bunavel';
import { PreviewQuery, SignupDto } from './dto/signup.dto';
import { SignupService } from './signup.service';

@Controller('/signup')
export class SignupController {
  private readonly signup = inject(SignupService);

  @Post('/', { body: SignupDto })
  async create(ctx: Ctx<'/', { body: typeof SignupDto }>) {
    const { id, transport } = await this.signup.welcome(ctx.body);

    ctx.status(201);

    return { email: ctx.body.email, mail: { id, transport } };
  }

  // The rendered welcome email, for a look in the browser.
  @Get('/preview', { query: PreviewQuery })
  async preview(ctx: Ctx<'/preview', { query: typeof PreviewQuery }>) {
    const html = await this.signup.preview(ctx.query.name);

    return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } });
  }
}
