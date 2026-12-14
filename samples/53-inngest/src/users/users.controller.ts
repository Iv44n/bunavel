import { Controller, Get, Post, inject, type Ctx } from 'bunavel';
import { z } from 'zod';
import { SignUpSchema } from './dto/sign-up.dto';
import { UsersService } from './users.service';

const IdParams = z.object({ id: z.string() });

@Controller('/users')
export class UsersController {
  private readonly users = inject(UsersService);

  @Post('/', { body: SignUpSchema })
  async signUp(ctx: Ctx<'/', { body: typeof SignUpSchema }>) {
    ctx.status(201);

    return await this.users.signUp(ctx.body.email);
  }

  @Get('/:id', { params: IdParams })
  findOne(ctx: Ctx<'/:id', { params: typeof IdParams }>) {
    return this.users.get(ctx.params.id);
  }

  @Post('/:id/activate', { params: IdParams })
  async activate(ctx: Ctx<'/:id/activate', { params: typeof IdParams }>) {
    return await this.users.activate(ctx.params.id);
  }
}
