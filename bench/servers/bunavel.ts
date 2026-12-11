import {
  Bunavel,
  Catch,
  Controller,
  Get,
  Injectable,
  Module,
  Post,
  REQUEST,
  Scope,
  UseGuards,
  UseInterceptors,
  inject,
  requestId,
  type ConfiguresMiddleware,
  type Context,
  type Ctx,
  type ExceptionFilter,
  type Interceptor,
  type Middleware,
  type MiddlewareConsumer,
  type ModuleImport,
  type Next,
} from '../../packages/bunavel/src/index';
import { AuthGuard, AuthModule, Can, Policy } from '../../packages/bunavel/src/auth';
import { ThrottlerGuard, ThrottlerModule } from '../../packages/bunavel/src/throttler';
import {
  CreateUser,
  DomainError,
  GROUP,
  Order,
  OrderQuery,
  PORT,
  PROJECTS,
  RATE_LIMIT,
  STATIC_DIR,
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

// ---- newer feature scenarios (one BENCH_GROUP per server process) ----

@Controller()
class MiddlewareController {
  @Get('/mw')
  mw() {
    return { mw: true };
  }
}

@Injectable()
class ScopedMiddleware implements Middleware {
  use(ctx: Context, next: Next) {
    ctx.header('x-scoped', '1');

    return next();
  }
}

@Module({ providers: [ScopedMiddleware], controllers: [MiddlewareController] })
class MiddlewareModule implements ConfiguresMiddleware {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(ScopedMiddleware).forRoutes('/mw');
  }
}

@Controller()
@UseGuards(ThrottlerGuard)
class LimitedController {
  @Get('/limited')
  limited() {
    return { ok: true };
  }
}

@Module({
  imports: [ThrottlerModule.forRoot([{ ttl: RATE_LIMIT.windowMs, limit: RATE_LIMIT.limit }])],
  controllers: [LimitedController],
})
class LimitModule {}

@Injectable({ scope: Scope.REQUEST })
class Tenant {
  readonly id = inject(REQUEST).headers.get('x-tenant');
}

@Controller()
class ScopedController {
  private readonly tenant = inject(Tenant); // makes the controller request-scoped too

  @Get('/scoped')
  scoped() {
    return { tenant: this.tenant.id };
  }
}

@Module({ providers: [Tenant], controllers: [ScopedController] })
class ScopedModule {}

const groupModules: Record<string, ModuleImport> = {
  middleware: MiddlewareModule,
  limit: LimitModule,
  scoped: ScopedModule,
};

@Module({
  imports: [
    AuthModule.forRoot({
      authenticate: (ctx) => userFromAuthorization(ctx.headers.get('authorization')),
    }),
    ...[groupModules[GROUP]].filter((m) => m !== undefined),
  ],
  providers: [UsersService, ProjectPolicy],
  controllers: [AppController, SecureController],
})
class AppModule {}

const app = await Bunavel.create(AppModule);

app.useGlobalFilters(new DomainErrorFilter());

if (GROUP === 'middleware')
  app.use((ctx, next) => {
    ctx.header('x-global', '1');

    return next();
  });

if (GROUP === 'limit') app.use(requestId());

if (GROUP === 'static') app.useStaticAssets(STATIC_DIR, { prefix: '/static' });

await app.listen(PORT);
