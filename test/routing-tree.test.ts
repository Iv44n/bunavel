// RouterModule.register(): module paths for every controller of a module, nested, combined
// with the global prefix and versions; @Mount providers keep their own paths.
import { afterEach, describe, expect, test } from 'bun:test';
import {
  Bunavel,
  Controller,
  Get,
  Module,
  Mount,
  RouterModule,
  Version,
  type Application,
  type Ctx,
  type Mountable,
} from 'bunavel';

const apps: Application[] = [];

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

@Controller('dashboard')
class DashboardController {
  @Get()
  show(ctx: Ctx) {
    return { route: ctx.route.path };
  }
}

@Controller('list')
class UserListController {
  @Get(':id')
  find(ctx: Ctx<':id'>) {
    return { id: ctx.params.id, route: ctx.route.path, version: ctx.route.version };
  }
}

@Controller()
class ReportsController {
  @Get('reports')
  reports() {
    return 'reports';
  }
}

@Mount()
class Hook implements Mountable {
  readonly path = '/hook';
  fetch() {
    return new Response('hook');
  }
}

@Module({ controllers: [UserListController], providers: [Hook] })
class UsersModule {}

@Module({ controllers: [ReportsController] })
class ReportsModule {}

@Module({ imports: [UsersModule, ReportsModule], controllers: [DashboardController] })
class AdminModule {}

@Controller('public')
class PublicController {
  @Get()
  hi() {
    return 'hi';
  }
}

const tree = RouterModule.register([
  {
    path: 'admin',
    module: AdminModule,
    children: [{ path: 'users', module: UsersModule }, ReportsModule],
  },
]);

async function make(imports: unknown[], setup: (app: Application) => void = () => {}) {
  @Module({ imports: imports as never, controllers: [PublicController] })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  setup(app);
  apps.push(app);

  return app;
}

describe('RouterModule', () => {
  test('nests module paths in front of controller prefixes', async () => {
    const app = await make([AdminModule, tree]);

    expect(await (await app.handle('/admin/dashboard')).json()).toEqual({
      route: '/admin/dashboard',
    });
    expect(await (await app.handle('/admin/users/list/4')).json()).toMatchObject({
      id: '4',
      route: '/admin/users/list/:id',
    });
    // A bare module child is { path: '', module }.
    expect(await (await app.handle('/admin/reports')).text()).toBe('reports');
    // Modules outside the tree keep their paths, and so do mounts inside it.
    expect(await (await app.handle('/public')).text()).toBe('hi');
    expect(await (await app.handle('/hook')).text()).toBe('hook');
    expect((await app.handle('/list/4')).status).toBe(404);
    expect((await app.handle('/dashboard')).status).toBe(404);
  });

  test('with the global prefix and URI versions: prefix, version, module path, controller', async () => {
    @Controller('things')
    class VersionedThings {
      @Get()
      @Version('2')
      list(ctx: Ctx) {
        return { route: ctx.route.path };
      }
    }
    @Module({ controllers: [VersionedThings] })
    class ThingsModule {}
    const app = await make(
      [
        AdminModule,
        ThingsModule,
        tree,
        RouterModule.register([{ path: 'inv', module: ThingsModule }]),
      ],
      (a) => {
        a.setGlobalPrefix('api', { exclude: ['admin/dashboard'] });
        a.enableVersioning({ type: 'uri' });
      },
    );

    expect(await (await app.handle('/api/v2/inv/things')).json()).toEqual({
      route: '/api/v2/inv/things',
    });
    expect((await app.handle('/api/admin/users/list/1')).status).toBe(200);
    // Excludes match the module path too.
    expect((await app.handle('/admin/dashboard')).status).toBe(200);
    expect((await app.handle('/api/admin/dashboard')).status).toBe(404);
  });

  test('errors: a module not in the app, two paths for one module, a bad tree', async () => {
    @Module({})
    class Elsewhere {}
    const missing = await make([RouterModule.register([{ path: 'x', module: Elsewhere }])]);

    await expect(missing.init()).rejects.toThrow(
      /RouterModule: Elsewhere is in the route tree but not imported anywhere in the app/,
    );
    const twice = await make([
      AdminModule,
      tree,
      RouterModule.register([{ path: 'other', module: UsersModule }]),
    ]);

    await expect(twice.init()).rejects.toThrow(
      /RouterModule: UsersModule is registered at both '\/admin\/users' and '\/other'/,
    );
    expect(() => RouterModule.register([{ path: 'a/*', module: AdminModule }])).toThrow(
      /a module path can't hold a wildcard/,
    );
    expect(() => RouterModule.register([{ module: AdminModule } as never])).toThrow(
      /every route needs a path/,
    );
  });

  test('a route the tree makes collide is a startup error', async () => {
    @Controller('admin/dashboard')
    class Clash {
      @Get()
      show() {}
    }
    const app = await make([AdminModule, tree], () => {});

    @Module({ controllers: [Clash] })
    class ClashModule {}
    const clashing = await make([AdminModule, ClashModule, tree]);

    await expect(clashing.init()).rejects.toThrow(/Duplicate route GET \/admin\/dashboard/);
    await app.init();
  });
});
