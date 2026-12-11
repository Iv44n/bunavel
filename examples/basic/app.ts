import { z } from 'zod';
import {
  Catch,
  Controller,
  Delete,
  Get,
  Injectable,
  InjectionToken,
  Module,
  NotFoundException,
  Post,
  SetMetadata,
  UnauthorizedException,
  UseFilters,
  UseGuards,
  UseInterceptors,
  inject,
  type CanActivate,
  type Context,
  type Ctx,
  type DynamicModule,
  type ExceptionFilter,
  type Interceptor,
  type OnModuleInit,
} from 'bunavel';

// ------------------------------------------------------------- config module

type AppConfig = { apiKey: string; greeting: string };
export const CONFIG = new InjectionToken<AppConfig>('CONFIG');

@Module({})
export class ConfigModule {
  static forRoot(load: () => AppConfig | Promise<AppConfig>): DynamicModule {
    return {
      module: ConfigModule,
      global: true,
      providers: [{ provide: CONFIG, useFactory: load }],
      exports: [CONFIG],
    };
  }
}

// -------------------------------------------------------------- users module

export const CreateUser = z.object({
  name: z.string().min(1),
  email: z.email(),
});
export type User = z.output<typeof CreateUser> & { id: number };

@Injectable()
export class UsersService implements OnModuleInit {
  private readonly config = inject(CONFIG);
  private readonly users = new Map<number, User>();
  private nextId = 1;
  initialized = false;

  onModuleInit() {
    this.initialized = true;
  }

  create(input: z.output<typeof CreateUser>): User {
    const user = { id: this.nextId++, ...input };

    this.users.set(user.id, user);

    return user;
  }
  find(id: number): User | undefined {
    return this.users.get(id);
  }
  list(): User[] {
    return [...this.users.values()];
  }
  remove(id: number): boolean {
    return this.users.delete(id);
  }
  greet(name: string): string {
    return `${this.config.greeting}, ${name}`;
  }
}

const IS_PUBLIC = Symbol('public');
const Public = () => SetMetadata(IS_PUBLIC, true);

class ApiKeyGuard implements CanActivate {
  private readonly config = inject(CONFIG);
  canActivate(ctx: Context): boolean {
    if (ctx.route.metadata.get(IS_PUBLIC)) return true;

    if (ctx.headers.get('x-api-key') !== this.config.apiKey) throw new UnauthorizedException();

    return true;
  }
}

class TimingInterceptor implements Interceptor {
  async intercept(ctx: Context, next: () => Promise<unknown>) {
    const start = performance.now();
    const result = await next();

    ctx.header('x-response-time', `${(performance.now() - start).toFixed(2)}ms`);

    return result;
  }
}

class UserGoneError extends Error {}

@Catch(UserGoneError)
class UserGoneFilter implements ExceptionFilter<UserGoneError> {
  catch(error: UserGoneError, ctx: Context) {
    ctx.status(410);

    return { statusCode: 410, message: error.message };
  }
}

const ListQuery = z.object({ limit: z.coerce.number().int().positive().max(100).default(20) });
const IdParams = z.object({ id: z.coerce.number().int().positive() });

@Controller('/users')
@UseGuards(ApiKeyGuard)
export class UsersController {
  private readonly users = inject(UsersService);

  @Get('/', { query: ListQuery })
  list(ctx: Ctx<'/', { query: typeof ListQuery }>) {
    return this.users.list().slice(0, ctx.query.limit);
  }

  @Get('/:id', { params: IdParams })
  get(ctx: Ctx<'/:id', { params: typeof IdParams }>) {
    const user = this.users.find(ctx.params.id);

    if (!user) throw new NotFoundException(`User ${ctx.params.id} not found`);

    return user;
  }

  @Post('/', { body: CreateUser })
  @UseInterceptors(TimingInterceptor)
  create(ctx: Ctx<'/', { body: typeof CreateUser }>) {
    ctx.status(201);

    return this.users.create(ctx.body);
  }

  @Delete('/:id', { params: IdParams })
  remove(ctx: Ctx<'/:id', { params: typeof IdParams }>) {
    if (!this.users.remove(ctx.params.id)) throw new NotFoundException();
  }

  @Get('/legacy/:name')
  @Public()
  @UseFilters(UserGoneFilter)
  legacy(ctx: Ctx<'/legacy/:name'>) {
    // ctx.params is inferred as { name: string } from the path alone.
    throw new UserGoneError(`${ctx.params.name} has moved on`);
  }
}

@Controller()
export class HealthController {
  private readonly users = inject(UsersService);

  @Get('/health')
  health() {
    return 'ok';
  }

  @Get('/hello/:name')
  hello(ctx: Ctx<'/hello/:name'>) {
    return { message: this.users.greet(ctx.params.name) };
  }
}

@Module({
  providers: [UsersService],
  controllers: [UsersController, HealthController],
  exports: [UsersService],
})
export class UsersModule {}

@Module({
  imports: [
    ConfigModule.forRoot(async () => ({ apiKey: 'secret', greeting: 'Hello' })),
    UsersModule,
  ],
})
export class AppModule {}
