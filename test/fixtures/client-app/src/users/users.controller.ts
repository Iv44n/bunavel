import { Controller, Delete, Get, NotFoundException, Patch, Post, type Ctx } from 'bunavel';
import { CreateUser, ListUsers, RenameUser, UserParams } from './users.dto';

export interface User {
  id: number;
  email: string;
  name: string;
  role: 'member' | 'admin';
  birthday: Date;
}

const users = new Map<number, User>();
let nextId = 1;

/** Reset between tests. */
export function resetUsers(): void {
  users.clear();
  nextId = 1;
}

@Controller('users')
export class UsersController {
  @Post('/', { body: CreateUser })
  create(ctx: Ctx<'/', { body: typeof CreateUser }>) {
    const { password: _password, ...fields } = ctx.body;
    const user: User = { id: nextId++, ...fields };

    users.set(user.id, user);
    ctx.status(201);

    return user;
  }

  @Get('/', { query: ListUsers })
  list(ctx: Ctx<'/', { query: typeof ListUsers }>) {
    const all = [...users.values()].filter((u) => !ctx.query.role || u.role === ctx.query.role);

    return { page: ctx.query.page, data: all };
  }

  @Get('/:id', { params: UserParams })
  async findOne(ctx: Ctx<'/:id', { params: typeof UserParams }>) {
    const user = users.get(ctx.params.id);

    if (!user) throw new NotFoundException(`User ${ctx.params.id} not found`);

    return user;
  }

  @Patch('/:id', { params: UserParams, body: RenameUser })
  rename(ctx: Ctx<'/:id', { params: typeof UserParams; body: typeof RenameUser }>) {
    const user = users.get(ctx.params.id);

    if (!user) throw new NotFoundException();

    user.name = ctx.body.name;

    return user;
  }

  @Delete('/:id', { params: UserParams })
  remove(ctx: Ctx<'/:id', { params: typeof UserParams }>) {
    users.delete(ctx.params.id);
    ctx.status(204);
  }
}
