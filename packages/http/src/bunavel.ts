import type { ModuleImport } from '@bunavel/core';
import { Container } from '@bunavel/core/internal';
import { Application } from './application';
import {
  type MicroserviceConnectOptions,
  microserviceHost,
  type StandaloneMicroservice,
} from './application/microservice-host';
import { bootstrap } from './bootstrap';

/** The app factory (Nest's `NestFactory`). */
export interface BunavelFactory {
  create(root: ModuleImport): Promise<Application>;
  /**
   * A standalone microservice (Nest's `NestFactory.createMicroservice()`); needs
   * `bunavel/microservices` imported:
   *
   *   const app = await Bunavel.createMicroservice(AppModule, { transport: Transport.TCP, options: { port: 3001 } });
   *   await app.listen();
   */
  createMicroservice(
    root: ModuleImport,
    options: MicroserviceConnectOptions,
  ): Promise<StandaloneMicroservice>;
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
};
