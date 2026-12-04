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
  Injectable,
  Module,
  Param,
  Post,
  Query,
  Req,
  Res,
  SetMetadata,
  UnauthorizedException,
  UseGuards,
  UseInterceptors,
  type ArgumentsHost,
  type CallHandler,
  type CanActivate,
  type ExceptionFilter,
  type ExecutionContext,
  type NestInterceptor,
  type PipeTransform,
} from '@nestjs/common';
import { HttpAdapterHost, NestFactory, Reflector } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { NodeAdapter } from '@nestjs/platform-node';
import type { z } from 'zod';
import {
  CreateUser,
  DomainError,
  Order,
  OrderQuery,
  PORT,
  PROJECTS,
  ability,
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

@Module({ providers: [UsersService], controllers: [AppController, SecureController] })
class AppModule {}

const adapter = process.env.ADAPTER ?? 'fastify';
const app =
  adapter === 'express'
    ? await NestFactory.create(AppModule, { logger: false })
    : await NestFactory.create(
        AppModule,
        adapter === 'node' ? new NodeAdapter() : new FastifyAdapter(),
        { logger: false },
      );
app.useGlobalFilters(new DomainErrorFilter(app.get(HttpAdapterHost)));
await app.listen(PORT, '127.0.0.1');
