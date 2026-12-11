// Versioned controllers shared by the routing tests, and make(): an app with versioning set.
import {
  Bunavel,
  Controller,
  Get,
  Module,
  Post,
  VERSION_NEUTRAL,
  Version,
  type Application,
  type Ctx,
  type VersioningOptions,
} from 'bunavel';

/** Apps made by make(); closed by closeApps() in afterEach. */
export const apps: Application[] = [];

export async function closeApps(): Promise<void> {
  for (const app of apps.splice(0)) await app.close();
}

@Controller('users')
export class UsersV1 {
  @Get(':id')
  @Version('1')
  find(ctx: Ctx<':id'>) {
    return { v: 1, id: ctx.params.id, route: ctx.route.path, version: ctx.route.version };
  }

  @Get(':id')
  @Version('2')
  findV2(ctx: Ctx<':id'>) {
    return { v: 2, id: ctx.params.id, route: ctx.route.path, version: ctx.route.version };
  }

  @Post()
  @Version(['1', '2'])
  create(ctx: Ctx) {
    return { created: true, version: ctx.route.version };
  }
}

@Version('3')
@Controller('users')
export class UsersV3 {
  @Get(':id')
  find() {
    return { v: 3 };
  }

  @Get('ping')
  @Version(VERSION_NEUTRAL)
  ping() {
    return { neutral: true };
  }
}

@Controller({ path: 'orders', version: ['1', '2'] })
export class Orders {
  @Get()
  list(ctx: Ctx) {
    return { orders: [], version: ctx.route.version };
  }
}

@Controller('status')
export class Status {
  @Get()
  status() {
    return { ok: true };
  }
}

export async function make(versioning: VersioningOptions | undefined, controllers: Function[]) {
  @Module({ controllers: controllers as never })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  if (versioning) app.enableVersioning(versioning);

  apps.push(app);

  return app;
}

export const all = [UsersV1, UsersV3, Orders, Status];
