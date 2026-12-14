import { Controller, Get, NotFoundException, Post, inject, type Ctx } from 'bunavel';
import { CreateUserDto } from './dto/create-user.dto';
import { IdempotencyHeaders, ListUsersQuery, UserParams } from './dto/user-query.dto';
import type { User } from './interfaces/user.interface';
import { UsersService } from './users.service';

/** Every route answers birthdays the way they came in: YYYY-MM-DD. */
const toJson = (user: User) => ({ ...user, birthday: user.birthday.toISOString().slice(0, 10) });

@Controller('users')
export class UsersController {
  private readonly users = inject(UsersService);

  // Ctx is checked against the decorator: naming another schema here is a compile error.
  @Post('/', { body: CreateUserDto, headers: IdempotencyHeaders })
  create(ctx: Ctx<'/', { body: typeof CreateUserDto; headers: typeof IdempotencyHeaders }>) {
    const user = this.users.create(ctx.body); // ctx.body.birthday is a Date

    ctx.status(201);

    return toJson(user);
  }

  @Get('/', { query: ListUsersQuery })
  list(ctx: Ctx<'/', { query: typeof ListUsersQuery }>) {
    // ctx.query.page and ctx.query.perPage are numbers with defaults applied.
    return {
      page: ctx.query.page,
      perPage: ctx.query.perPage,
      data: this.users.list(ctx.query).map(toJson),
    };
  }

  @Get('/:id', { params: UserParams })
  findOne(ctx: Ctx<'/:id', { params: typeof UserParams }>) {
    const user = this.users.findOne(ctx.params.id); // id: number

    if (!user) throw new NotFoundException(`User ${ctx.params.id} not found`);

    return toJson(user);
  }
}
