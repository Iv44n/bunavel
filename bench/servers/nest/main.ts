// NestJS 12. ADAPTER=node|fastify|express picks the HTTP adapter; runs on Node (dist/) or Bun (main.ts).
import 'reflect-metadata';
import {
  BadRequestException,
  Body,
  Catch,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Module,
  Param,
  Post,
  Query,
  Req,
  Res,
  Scope,
  SetMetadata,
  UnauthorizedException,
  UseGuards,
  UseInterceptors,
  type ArgumentsHost,
  type CallHandler,
  type CanActivate,
  type ExceptionFilter,
  type ExecutionContext,
  type MiddlewareConsumer,
  type NestInterceptor,
  type NestMiddleware,
  type NestModule,
  type PipeTransform,
} from '@nestjs/common';
import { HttpAdapterHost, NestFactory, REQUEST, Reflector } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { NodeAdapter, type NestNodeApplication } from '@nestjs/platform-node';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import type { z } from 'zod';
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
  ability,
  requestIdFor,
  userFromAuthorization,
  type AbilityCheck,
  type BenchUser,
} from '../schema';

class ZodPipe implements PipeTransform {
  constructor(private readonly schema: z.ZodType) {}
  transform(value: unknown) {
    const r = this.schema.safeParse(value);

    if (!r.success) throw new BadRequestException(r.error.issues);

    return r.data;
  }
}

/** Sets a response header on whichever adapter is in use (fastify reply.header / node+express setHeader). */
function setHeader(
  res: {
    header?: (k: string, v: string) => unknown;
    setHeader?: (k: string, v: string) => unknown;
  },
  key: string,
  value: string,
) {
  if (typeof res.header === 'function') res.header(key, value);
  else res.setHeader!(key, value);
}

type AuthedRequest = {
  headers: Record<string, string | undefined>;
  user?: BenchUser;
  params: Record<string, string>;
};

@Injectable()
class UsersService {
  find(id: string) {
    return { id, name: 'Ada' };
  }
}

@Controller()
class AppController {
  constructor(private readonly users: UsersService) {}

  @Get('/health')
  health() {
    return 'ok';
  }

  @Get('/users/:id')
  get(@Param('id') id: string) {
    return this.users.find(id);
  }

  @Post('/users')
  @HttpCode(201)
  create(@Body(new ZodPipe(CreateUser)) body: z.output<typeof CreateUser>) {
    return { id: 1, ...body };
  }

  @Get('/boom')
  boom() {
    throw new DomainError('sku-1 is out of stock');
  }
}

// ---- feature scenarios ----

@Injectable()
class AuthGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const user = userFromAuthorization(req.headers.authorization);

    if (!user) throw new UnauthorizedException();

    req.user = user;

    return true;
  }
}

/** Nest docs' authorization pattern: route metadata + a generic guard that reads it with the Reflector. */
type PolicyHandler = { check: AbilityCheck; resolve: (req: AuthedRequest) => unknown[] };
const CHECK_POLICY = 'check_policy';
const CheckPolicy = (name: string, resolve: PolicyHandler['resolve']) =>
  SetMetadata(CHECK_POLICY, { check: ability(name), resolve } satisfies PolicyHandler);

@Injectable()
class PoliciesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}
  canActivate(context: ExecutionContext) {
    const handler = this.reflector.get<PolicyHandler | undefined>(
      CHECK_POLICY,
      context.getHandler(),
    );

    if (!handler) return true;

    const req = context.switchToHttp().getRequest<AuthedRequest>();

    if (!handler.check(req.user!, ...handler.resolve(req))) throw new ForbiddenException();

    return true;
  }
}

@Injectable()
class VersionInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    setHeader(context.switchToHttp().getResponse(), 'x-api-version', '1');

    return next.handle();
  }
}

@Controller()
@UseGuards(AuthGuard)
@UseInterceptors(VersionInterceptor)
class SecureController {
  @Get('/me')
  me(@Req() req: AuthedRequest) {
    return req.user;
  }

  @Get('/projects/:id')
  @UseGuards(PoliciesGuard)
  @CheckPolicy('project.view', (req) => [PROJECTS.get(req.params.id!)])
  project(@Param('id') id: string) {
    return PROJECTS.get(id);
  }

  @Post('/orders')
  @HttpCode(201)
  order(
    @Query(new ZodPipe(OrderQuery)) query: z.output<typeof OrderQuery>,
    @Body(new ZodPipe(Order)) body: z.output<typeof Order>,
    @Res({ passthrough: true }) res: Parameters<typeof setHeader>[0],
  ) {
    // Literal header: the cookie APIs differ per adapter (res.cookie on Express, @fastify/cookie on Fastify).
    setHeader(res, 'set-cookie', 'last_order=1; Path=/; HttpOnly; SameSite=Lax');

    return { id: 1, dryRun: query.dryRun === 'true', ...body };
  }
}

@Catch(DomainError)
class DomainErrorFilter implements ExceptionFilter {
  constructor(private readonly adapterHost: HttpAdapterHost) {}
  catch(error: DomainError, host: ArgumentsHost) {
    const { httpAdapter } = this.adapterHost;

    httpAdapter.reply(
      host.switchToHttp().getResponse(),
      { statusCode: 422, code: error.code, message: error.message },
      422,
    );
  }
}

// ---- newer feature scenarios (one BENCH_GROUP per server process) ----

/** Connect-style middleware gets the raw response on every adapter (Node's ServerResponse API). */
type RawResponse = Parameters<typeof setHeader>[0];
type RawRequest = { headers: Record<string, string | string[] | undefined> };

@Controller()
class MiddlewareController {
  @Get('/mw')
  mw() {
    return { mw: true };
  }
}

@Injectable()
class ScopedMiddleware implements NestMiddleware {
  use(_req: RawRequest, res: RawResponse, next: () => void) {
    setHeader(res, 'x-scoped', '1');
    next();
  }
}

@Module({ providers: [ScopedMiddleware], controllers: [MiddlewareController] })
class MiddlewareModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(ScopedMiddleware).forRoutes('mw');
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
  readonly id: string | undefined;
  constructor(@Inject(REQUEST) req: AuthedRequest) {
    this.id = req.headers['x-tenant'];
  }
}

@Controller()
class ScopedController {
  constructor(private readonly tenant: Tenant) {} // makes the controller request-scoped too

  @Get('/scoped')
  scoped() {
    return { tenant: this.tenant.id };
  }
}

@Module({ providers: [Tenant], controllers: [ScopedController] })
class ScopedModule {}

const groupModules: Record<string, new () => unknown> = {
  middleware: MiddlewareModule,
  limit: LimitModule,
  scoped: ScopedModule,
};

@Module({
  imports: [groupModules[GROUP]].filter((m) => m !== undefined),
  providers: [UsersService],
  controllers: [AppController, SecureController],
})
class AppModule {}

const adapter = process.env.ADAPTER ?? 'fastify';
const app =
  adapter === 'express'
    ? await NestFactory.create<NestExpressApplication>(AppModule, { logger: false })
    : adapter === 'node'
      ? await NestFactory.create<NestNodeApplication>(AppModule, new NodeAdapter(), {
          logger: false,
        })
      : await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), {
          logger: false,
        });

app.useGlobalFilters(new DomainErrorFilter(app.get(HttpAdapterHost)));

if (GROUP === 'middleware')
  app.use((_req: RawRequest, res: RawResponse, next: () => void) => {
    setHeader(res, 'x-global', '1');
    next();
  });

if (GROUP === 'limit')
  app.use((req: RawRequest, res: RawResponse, next: () => void) => {
    const incoming = req.headers['x-request-id'];

    setHeader(res, 'x-request-id', requestIdFor(typeof incoming === 'string' ? incoming : null));
    next();
  });

if (GROUP === 'static') {
  // Each adapter's documented way: serve-static (Express, Node adapter) or @fastify/static.
  if (adapter === 'fastify')
    (app as NestFastifyApplication).useStaticAssets({ root: STATIC_DIR, prefix: '/static/' });
  else if (adapter === 'node')
    (app as NestNodeApplication).useStaticAssets(STATIC_DIR, { prefix: '/static' });
  else (app as NestExpressApplication).useStaticAssets(STATIC_DIR, { prefix: '/static' });
}

await app.listen(PORT, '127.0.0.1');
