import type { ModuleImport, ModuleRef } from '@bunavel/core';
import { Container, runAfterShutdown } from '@bunavel/core/internal';
import { Bunavel } from '@bunavel/http';
import { bootstrap, registerMicroserviceHost, SHUTDOWN_CONTROLLER } from '@bunavel/http/internal';
import type { MicroserviceOptions } from '../interfaces/microservice-options.interface';
import { wireOf } from '../wire/resolve-wire';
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
    // A wire or codec that can't work fails before the app is built.
    wireOf(options as MicroserviceOptions, 'server');
    const container = new Container();
    const ref = await bootstrap(root, container);

    try {
      return new MicroserviceApplication(container, ref, options as MicroserviceOptions);
    } catch (error) {
      // Options the transport refused (an unknown one): shut the built app down again.
      await tearDown(container, ref);
      throw error;
    }
  },
});

/** `Bunavel.createMicroservice()`, as a function. */
export function createMicroservice(
  root: ModuleImport,
  options: MicroserviceOptions,
): Promise<MicroserviceApplication> {
  return Bunavel.createMicroservice(root, options);
}

/**
 * Shuts down an app that was bootstrapped but never handed out, as close() would minus
 * beforeShutdown: it never served anything, so there is nothing to wait out (pre-stop
 * delays). SHUTDOWN_SIGNAL aborts, then onModuleDestroy, beforeApplicationShutdown and
 * onApplicationShutdown run, then the framework's last phase (the logger closing).
 */
async function tearDown(container: Container, root: ModuleRef): Promise<void> {
  (root.get(SHUTDOWN_CONTROLLER) as AbortController).abort('close');

  for (const hook of ['onModuleDestroy', 'beforeApplicationShutdown', 'onApplicationShutdown'])
    await container.runHook(hook, undefined, { reverse: true, isolate: true }).catch(() => {});

  // The framework's last phase too: the logger flushes and closes its output.
  await runAfterShutdown(container);
}
