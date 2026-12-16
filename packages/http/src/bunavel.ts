import type { ModuleImport } from '@bunavel/core';
import { Container } from '@bunavel/core/internal';
import { Application } from './application';
import { createApplicationContext } from './application/create-application-context';
import {
  type MicroserviceConnectOptions,
  microserviceHost,
  type StandaloneMicroservice,
} from './application/microservice-host';
import type { StandaloneApplicationContext } from './application/standalone-context';
import { bootstrap } from './bootstrap';
import type { ApplicationContextOptions } from './interfaces/application-context-options.interface';
import type { ClusterOptions, ClusterWorker } from './interfaces/cluster-options.interface';

/** The app factory. */
export interface BunavelFactory {
  create(root: ModuleImport): Promise<Application>;
  /**
   * A standalone microservice; needs `bunavel/microservices` imported:
   *
   *   const app = await Bunavel.createMicroservice(AppModule, { transport: Transport.TCP, options: { port: 3001 } });
   *   await app.listen();
   */
  createMicroservice(
    root: ModuleImport,
    options: MicroserviceConnectOptions,
  ): Promise<StandaloneMicroservice>;
  /**
   * The app without a server, booted (onModuleInit and onApplicationBootstrap ran), for
   * scripts, jobs, migrations, CLI commands and workers:
   *
   *   await using ctx = await Bunavel.createApplicationContext(AppModule);
   *   await ctx.get(Mailer).sendDigest();
   */
  createApplicationContext(
    root: ModuleImport,
    options?: ApplicationContextOptions,
  ): Promise<StandaloneApplicationContext>;
  /**
   * Runs `main` in several processes sharing one port (one per core with `workers: 'auto'`;
   * default `$WEB_CONCURRENCY`, else 1). This process becomes a supervisor that restarts crashed
   * workers and forwards SIGTERM/SIGINT to them; each worker runs `main`, and its
   * `listen()` turns on `reusePort` by itself. With one worker it just calls `main`:
   *
   *   await Bunavel.cluster(async ({ index, count }) => {
   *     const app = await Bunavel.create(AppModule);
   *     app.enableShutdownHooks();
   *     await app.listen({ port: 3000 });
   *   }, { workers: 'auto' });
   *
   * Connections are spread between workers on Linux only (SO_REUSEPORT).
   */
  cluster(main: (worker: ClusterWorker) => unknown, options?: ClusterOptions): Promise<void>;
}

export const Bunavel: BunavelFactory = {
  async create(root: ModuleImport): Promise<Application> {
    const container = new Container();

    return new Application(container, await bootstrap(root, container));
  },

  async createMicroservice(
    root: ModuleImport,
    options: MicroserviceConnectOptions,
  ): Promise<StandaloneMicroservice> {
    const host = microserviceHost('Bunavel.createMicroservice');

    return (await host.createStandalone(root, options)) as StandaloneMicroservice;
  },

  createApplicationContext(
    root: ModuleImport,
    options?: ApplicationContextOptions,
  ): Promise<StandaloneApplicationContext> {
    return createApplicationContext(root, options);
  },

  async cluster(main: (worker: ClusterWorker) => unknown, options?: ClusterOptions): Promise<void> {
    // Loaded on first use: apps that never cluster don't pay for the supervisor.
    const { runCluster } = await import('./cluster/cluster');

    return runCluster(main, options);
  },
};
