import type { ModuleImport } from '@bunavel/core';
import { Container } from '@bunavel/core/internal';
import { Application } from './application';
import { bootstrap } from './bootstrap';

export const Bunavel = {
  async create(root: ModuleImport): Promise<Application> {
    const container = new Container();
    return new Application(container, await bootstrap(root, container));
  },
};
