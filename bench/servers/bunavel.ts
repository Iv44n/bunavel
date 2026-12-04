import { Bunavel, Controller, Get, Module, Post, inject, type Ctx } from '../../packages/bunavel/src/index';
import { CreateUser, PORT } from './schema';

class UsersService {
  find(id: string) {
    return { id, name: 'Ada' };
  }
}

@Controller()
class AppController {
  private readonly users = inject(UsersService);

  @Get('/health')
  health() {
    return 'ok';
  }

  @Get('/users/:id')
  get(ctx: Ctx<'/users/:id'>) {
    return this.users.find(ctx.params.id);
  }

  @Post('/users', { body: CreateUser })
  create(ctx: Ctx<'/users', { body: typeof CreateUser }>) {
    ctx.status(201);
    return { id: 1, ...ctx.body };
  }
}

@Module({ providers: [UsersService], controllers: [AppController] })
class AppModule {}

const app = await Bunavel.create(AppModule);
await app.listen(PORT);
