import type { ModuleImport } from '@bunavel/core';
import { Container } from '@bunavel/core/internal';
import { Bunavel } from '@bunavel/http';
import { bootstrap, registerMicroserviceHost } from '@bunavel/http/internal';
import type { MicroserviceOptions } from '../interfaces/microservice-options.interface';
import { Microservice } from './microservice';
import { MicroserviceApplication } from './microservice-application';

declare module '@bunavel/http' {
  /** Types `app.connectMicroservice()` and `Bunavel.createMicroservice()`. */
  interface MicroserviceTypes {
    options: MicroserviceOptions;
    microservice: Microservice;
    application: MicroserviceApplication;
  }
}

/**
 * `app.connectMicroservice()` and `Bunavel.createMicroservice()` live in `@bunavel/http` and
 * call this host, which loading this package registers (http doesn't depend on it).
 */
registerMicroserviceHost({
  connect: (app, options) =>
    new Microservice(
      app.container,
      app.root,
      options as MicroserviceOptions,
      (options as MicroserviceOptions).inheritAppConfig ? app.globals : undefined,
      true,
    ),
  // Bootstrapped with the http copy this package imports, whichever copy's Bunavel called it.
  createStandalone: async (root, options) => {
    const container = new Container();
    const ref = await bootstrap(root, container);
    return new MicroserviceApplication(container, ref, options as MicroserviceOptions);
  },
});

/** `Bunavel.createMicroservice()`, as a function. */
export function createMicroservice(
  root: ModuleImport,
  options: MicroserviceOptions,
): Promise<MicroserviceApplication> {
  return Bunavel.createMicroservice(root, options);
}
