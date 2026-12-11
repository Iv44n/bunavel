// Bundled by test/cli-build.test.ts, with and without minification: TC39 decorators, the
// Symbol.metadata polyfill, SetMetadata read by a guard, DI by class and schema validation.
import {
  Bunavel,
  Controller,
  Get,
  Injectable,
  Module,
  SetMetadata,
  UseGuards,
  inject,
  type CanActivate,
  type Context,
  type Ctx,
} from 'bunavel';
import { z } from 'zod';

const TAG = Symbol('tag');

const Tag = (value: string) => (_target: unknown, context: ClassDecoratorContext) => {
  context.metadata[TAG] = [value];
};

const ALLOW = Symbol('allow');

@Injectable()
@Tag('tagged')
class TaggedService {
  whoAmI() {
    return this.constructor.name;
  }
}

class AllowGuard implements CanActivate {
  canActivate(ctx: Context) {
    return ctx.route.metadata.get(ALLOW) === 'allowed';
  }
}

const Params = z.object({ id: z.coerce.number().int() });

@Controller('/things')
@UseGuards(AllowGuard)
class ThingsController {
  private readonly service = inject(TaggedService);

  @Get('/:id', { params: Params })
  @SetMetadata(ALLOW, 'allowed')
  get(ctx: Ctx<'/:id', { params: typeof Params }>) {
    return { id: ctx.params.id, by: this.service.whoAmI(), guard: ctx.route.metadata.get(ALLOW) };
  }
}

@Module({ controllers: [ThingsController], providers: [TaggedService] })
class AppModule {}

const app = await Bunavel.create(AppModule);
const response = await (await app.handle('/things/7')).json();
const invalid = (await app.handle('/things/abc')).status;
const metadata = (TaggedService[Symbol.metadata] as Record<symbol, unknown> | null)?.[TAG];

console.log(
  JSON.stringify({
    metadata,
    className: TaggedService.name,
    routes: app.routeList().map((r) => [r.method, r.path]),
    response,
    invalid,
  }),
);
await app.close();
