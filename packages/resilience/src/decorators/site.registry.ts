import type { ModuleRef } from '@bunavel/core';
import type { Site } from '../interfaces/site.interface';
import { ResilienceService } from '../resilience.service';

export const sites = new WeakMap<Function, Site>();
/** Instances built inside DI, and the module that built them (from the method decorators' initializers). */
export const instanceRefs = new WeakMap<object, ModuleRef>();
const refServices = new WeakMap<ModuleRef, ResilienceService | null>();
/** Instances and classes seen by an app's ResilienceExplorer. */
const owners = new WeakMap<object, ResilienceService>();
let standalone: ResilienceService | undefined;

/** @internal The app's service for this instance; a shared default outside DI. */
export function serviceFor(self: object): ResilienceService {
  const ref = instanceRefs.get(self);

  if (ref) {
    let svc = refServices.get(ref);

    if (svc === undefined) {
      svc = ref.get(ResilienceService, { optional: true }) ?? null;
      refServices.set(ref, svc);
    }

    if (svc) return svc;
  }

  return (
    owners.get(self) ?? owners.get(self.constructor) ?? (standalone ??= new ResilienceService({}))
  );
}

/** @internal Called by the explorer for every instance and class of an app. */
export function claim(target: object, svc: ResilienceService): void {
  owners.set(target, svc);
}
