import type { Class } from '@bunavel/core';
import { isMount, type Mountable } from '../http/decorators/mount.decorator';
import type { ErrorMapper } from '../http/error-mapping/error-mapper.interface';
import { ErrorMappers } from '../http/error-mapping/error-mappers';
import { isSqlErrorsMapper, sqlErrors } from '../http/error-mapping/sql-errors';
import type { Routes } from '../http/router/router';
import { describeTarget } from '../utils/describe-target';
import { singleton } from '../utils/singleton';
import { getGateway } from '../ws/decorators/web-socket-gateway.decorator';
import { serverWideOptions } from '../ws/gateway/server-wide-options';
import { ControllerRoutes } from './controller-routes';

export abstract class RouteTable extends ControllerRoutes {
  /** Custom mappers first, then modules' (ErrorMappers), then the defaults the app hasn't replaced. */
  private resolvedMappers(): ErrorMapper[] {
    const mappers = [...this.errorMappers, ...(this.root.get(ErrorMappers) as ErrorMappers).all()];
    if (this.defaultErrorMappings && !mappers.some(isSqlErrorsMapper)) mappers.push(sqlErrors());
    return mappers;
  }

  protected compile(): Routes {
    // Transients built for routes (guards, interceptors) live as long as the app.
    this.container.trackTransients = true;
    try {
      return this.compileRoutes();
    } finally {
      this.container.trackTransients = false;
    }
  }

  private compileRoutes(): Routes {
    // Start clean so a retry after a failed compile can't duplicate entries.
    this.entries.length = 0;
    this.definitions.length = 0;
    this.gateways.length = 0;
    const routes: Routes = {};
    this.fallbackErrors = undefined;
    this.mappers = this.resolvedMappers();
    this.middleware = this.collectMiddleware();
    this.notFoundRoute = this.compileNotFound();
    const mounts = [...this.mounts];
    const disabledMounts = new Set<Function>();
    for (const mod of this.container.modules) {
      for (const controllerClass of mod.controllers) {
        this.compileController(mod, controllerClass, routes);
      }
      for (const record of mod.records.values()) {
        if (typeof record.token !== 'function') continue;
        if (getGateway(record.token)) this.compileGatewayRoute(mod, record.token as Class, routes);
        else if (isMount(record.token)) {
          const instance = singleton(mod, record.token as Class<Mountable>, 'Mount');
          if (!instance) throw new Error(`Mount ${record.token.name} could not be resolved`);
          if (instance.path === null) disabledMounts.add(record.token);
          else
            mounts.push({
              path: instance.path,
              fetch: (req, server) => instance.fetch(req, server),
              owner: record.token.name,
              controller: record.token,
              exact: instance.exact === true,
            });
        }
      }
    }
    // Fail at boot (also for init()/handle()), not first at listen(), on conflicting options.
    serverWideOptions(this.gateways);
    for (const m of mounts) this.compileMount(m, routes);
    for (const d of this.statics) this.compileStatic(d, routes);
    this.compileHtml(routes);
    for (const g of this.middleware.groups) {
      for (const t of g.include) {
        // A config-disabled mount (path null) legitimately has no routes.
        if (!g.hits.has(t) && !(typeof t === 'function' && disabledMounts.has(t))) {
          console.warn(
            `[bunavel] ${g.module}: middleware forRoutes(${describeTarget(t)}) matches no routes`,
          );
        }
      }
    }
    return routes;
  }
}
