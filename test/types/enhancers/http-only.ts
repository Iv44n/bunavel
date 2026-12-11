// Enhancer typing as an HTTP-only app sees it. Typechecked twice by `bun run typecheck`: alone
// (tsconfig.json here: no microservices anywhere in the program), and with
// with-microservices.ts in the same program (tsconfig.types.json), where `bunavel/microservices`
// widens @UseGuards() and friends. Inline enhancers must keep a typed `ctx` either way.
import {
  Bunavel,
  Catch,
  Controller,
  Get,
  HttpException,
  Module,
  UseFilters,
  UseGuards,
  UseInterceptors,
  type CanActivate,
  type Context,
  type ExceptionFilter,
  type Interceptor,
} from 'bunavel';

class Guard implements CanActivate {
  canActivate(ctx: Context) {
    return ctx.req.headers.has('x');
  }
}
class AsyncGuard implements CanActivate {
  async canActivate(ctx: Context) {
    return ctx.req !== undefined;
  }
}
const objectGuard: CanActivate = { canActivate: (ctx) => ctx.req.method === 'GET' };

@Catch(HttpException)
class HttpFilter implements ExceptionFilter<HttpException> {
  catch(error: HttpException, ctx: Context) {
    return new Response(error.message + ctx.req.url);
  }
}
class CatchAll implements ExceptionFilter {
  catch(error: unknown, ctx: Context) {
    return new Response(String(error) + ctx.req.url);
  }
}
class Timing implements Interceptor {
  async intercept(ctx: Context, next: () => Promise<unknown>) {
    void ctx.req;

    return next();
  }
}

@Controller('/a')
@UseGuards(Guard, AsyncGuard, objectGuard)
@UseFilters(HttpFilter, CatchAll, new HttpFilter())
@UseInterceptors(Timing, new Timing())
export class Inline {
  @Get('/')
  @UseGuards({ canActivate: (ctx) => ctx.req.method === 'GET' })
  guard() {}

  @Get('/b')
  @UseInterceptors({
    intercept: (ctx, next) => {
      void ctx.req;

      return next();
    },
  })
  interceptor() {}

  @Get('/c')
  @UseFilters({ catch: (error, ctx) => new Response(String(error) + ctx.req.url) })
  filter() {}
}

@Module({ controllers: [Inline] })
class AppModule {}

const app = await Bunavel.create(AppModule);

app.useGlobalGuards(Guard, { canActivate: (ctx) => ctx.req !== undefined });

class NotAGuard {
  nope() {}
}
// @ts-expect-error not a guard
@UseGuards(NotAGuard)
export class NotGuarded {}

// @ts-expect-error a guard for some other context
@UseGuards({ canActivate: (ctx: string) => ctx !== '' })
export class WrongContext {}
