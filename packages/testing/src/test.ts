import type { ModuleImport, ModuleOptions } from '@bunavel/core';
import { RootTestModule } from './root-test.module';
import { TestingModuleBuilder } from './testing-module-builder';
import { isMetadata } from './utils/is-metadata';

/** Testing modules: `Test.createTestingModule(AppModule).overrideProvider(X).useValue(fake).compile()`. */
export const Test = {
  /** Start from a module class, a dynamic module, or `{ imports, providers, controllers }`. */
  createTestingModule(root: ModuleImport | ModuleOptions): TestingModuleBuilder {
    return new TestingModuleBuilder(isMetadata(root) ? { module: RootTestModule, ...root } : root);
  },
};
