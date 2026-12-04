import {
  Bunavel,
  Catch,
  Controller,
  Get,
  Module,
  Post,
  UseGuards,
  UseInterceptors,
  inject,
  type Context,
  type Ctx,
  type ExceptionFilter,
  type Interceptor,
} from '../../packages/bunavel/src/index';
import { AuthGuard, AuthModule, Can, Policy } from '../../packages/bunavel/src/auth';
import {
  CreateUser,
  DomainError,
  Order,
  OrderQuery,
  PORT,
  PROJECTS,
  canViewProject,
  userFromAuthorization,
  type BenchUser,
} from './schema';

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

  @Get('/boom')
  boom() {
    throw new DomainError('sku-1 is out of stock');
  }
}

// ---- feature scenarios ----

class VersionInterceptor implements Interceptor {
  intercept(ctx: Context, next: () => Promise<unknown>) {
    ctx.header('x-api-version', '1');
    return next();
  }
}

@Policy('project')
class ProjectPolicy {
  view(user: BenchUser, project: { ownerId: string } | undefined) {
    return canViewProject(user, project);
  }
}

@Controller()
@UseGuards(AuthGuard)
@UseInterceptors(VersionInterceptor)
class SecureController {
  @Get('/me')
  me(ctx: Ctx<'/me'>) {
    return ctx.user;
  }

  @Get('/projects/:id')
  @Can('project.view', (ctx) => [PROJECTS.get((ctx.params as { id: string }).id)])
  project(ctx: Ctx<'/projects/:id'>) {
    return PROJECTS.get(ctx.params.id);
  }

  @Post('/orders', { query: OrderQuery, body: Order })
  order(ctx: Ctx<'/orders', { query: typeof OrderQuery; body: typeof Order }>) {
    ctx.cookies.set('last_order', '1', { path: '/', httpOnly: true });
    ctx.status(201);
    return { id: 1, dryRun: ctx.query.dryRun === 'true', ...ctx.body };
  }
}

@Catch(DomainError)
class DomainErrorFilter implements ExceptionFilter<DomainError> {
  catch(error: DomainError, ctx: Context) {
    ctx.status(422);
    return { statusCode: 422, code: error.code, message: error.message };
  }
}

@Module({
  imports: [
    AuthModule.forRoot({
      authenticate: (ctx) => userFromAuthorization(ctx.headers.get('authorization')),
    }),
  ],
  providers: [UsersService, ProjectPolicy],
  controllers: [AppController, SecureController],
})
class AppModule {}

const app = await Bunavel.create(AppModule);
app.useGlobalFilters(new DomainErrorFilter());
await app.listen(PORT);
