import { inject, ModuleRef } from '@bunavel/core';
import { checkClass } from './decorators/site.resolver';
import { claim } from './decorators/site.registry';
import { wrapInheritedHandlers } from './decorators/resilience.wrapper';
import { ResilienceService } from './resilience.service';

/**
 * Ties the app's instances to its ResilienceService (so decorators find its presets and
 * state) and resolves every decorated method at boot, so an unknown preset or a missing
 * fallback method fails startup instead of the first call.
 */
export class ResilienceExplorer {
  private readonly moduleRef = inject(ModuleRef);
  private readonly service = inject(ResilienceService);
  private readonly seen = new WeakSet<object>();

  async onModuleInit(): Promise<void> {
    await this.service.connectEvents();
    this.explore();
  }

  /** Again after app.init() built route guards, interceptors and filters. */
  onApplicationBootstrap(): void {
    this.explore();
  }

  private explore(): void {
    const svc = this.service;

    const visit = (target: object, cls: Function) => {
      if (this.seen.has(target)) return;

      this.seen.add(target);
      claim(target, svc);
      wrapInheritedHandlers(cls);
      checkClass(cls, svc);
    };

    for (const mod of this.moduleRef.container.modules) {
      for (const instance of mod.instances()) {
        if (typeof instance !== 'object' || instance === null) continue;

        const ctor: unknown = instance.constructor;

        // A useValue object may have no constructor (Object.create(null)), or be a plain object.
        if (typeof ctor !== 'function' || ctor === Object) continue;

        visit(instance, ctor);
      }

      // Request-scoped and transient classes are built later, per request or injection.
      for (const { cls } of mod.nonSingletons()) visit(cls, cls);

      for (const cls of mod.controllers) visit(cls, cls);
    }
  }
}
