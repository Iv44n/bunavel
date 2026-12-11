import { Module, type DynamicModule } from '@bunavel/core';
import type { RouteTree } from './interfaces/route-tree.interface';
import { ROUTE_TREE } from './routing.constants';
import { checkRouteTree } from './utils/flatten-route-tree';

/**
 * Serves every controller of a module under a path, nesting as the tree does. The modules
 * are still imported where they belong; this only says where their routes live.
 *
 *   imports: [AdminModule, UsersModule, RouterModule.register([
 *     { path: 'admin', module: AdminModule, children: [{ path: 'users', module: UsersModule }] },
 *   ])]
 *   // UsersModule's @Controller('list') routes are served at /admin/users/list
 */
@Module({})
export class RouterModule {
  static register(routes: RouteTree[]): DynamicModule {
    checkRouteTree(routes);

    return { module: RouterModule, providers: [{ provide: ROUTE_TREE, useValue: routes }] };
  }
}
