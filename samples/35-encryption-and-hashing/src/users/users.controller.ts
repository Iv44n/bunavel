import {
  Controller,
  Get,
  NotFoundException,
  Post,
  UnauthorizedException,
  inject,
  type Ctx,
} from 'bunavel';
import { z } from 'zod';
import { ByEmail, CreateUser, Login } from './dto/user.dto';
import { UsersService } from './users.service';

const IdParams = z.object({ id: z.uuid() });

// A real app would guard the lookups below (AuthGuard plus a policy): they return personal data.
@Controller('/users')
export class UsersController {
  private readonly users = inject(UsersService);

  @Post('/', { body: CreateUser })
  async create(ctx: Ctx<'/', { body: typeof CreateUser }>) {
    ctx.status(201);

    return this.users.create(ctx.body);
  }

  @Post('/login', { body: Login })
  async login(ctx: Ctx<'/login', { body: typeof Login }>) {
    const user = await this.users.login(ctx.body.email, ctx.body.password);

    if (!user) throw new UnauthorizedException('Wrong email or password');

    return user;
  }

  // Found through the blind index: no row is decrypted to search.
  @Get('/by-email', { query: ByEmail })
  byEmail(ctx: Ctx<'/by-email', { query: typeof ByEmail }>) {
    const user = this.users.findByEmail(ctx.query.email);

    if (!user) throw new NotFoundException();

    return user;
  }

  @Get('/:id', { params: IdParams })
  findOne(ctx: Ctx<'/:id', { params: typeof IdParams }>) {
    const user = this.users.findOne(ctx.params.id);

    if (!user) throw new NotFoundException();

    return user;
  }
}
