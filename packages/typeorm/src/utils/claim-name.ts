import type { ModuleRef } from '@bunavel/core';
import { currentModuleRef } from '@bunavel/core/internal';
import type { DataSource, EntityTarget, ObjectLiteral } from 'typeorm';
import { entitiesIn } from '../entities-registry';

// Per app (its container): the data source names registered so far, and the data sources
// initialized, to destroy if the boot fails after them.
const claimed = new WeakMap<object, Set<string>>();
const initialized = new WeakMap<object, Set<DataSource>>();

/**
 * One data source's registration in an app, built in its module's context before the data
 * source (which injects it): claims the name, so two registrations with one name fail boot
 * before either connects, and finds the app's `forFeature()` entities.
 */
export class Registration {
  private readonly ref: ModuleRef | null = currentModuleRef();

  constructor(readonly name: string) {
    if (!this.ref) return;

    let names = claimed.get(this.ref.container);

    if (!names) claimed.set(this.ref.container, (names = new Set()));

    if (names.has(name)) {
      void this.failBoot();
      throw new Error(
        `TypeOrmModule: the data source name "${name}" is registered twice; give each data source its own name`,
      );
    }

    names.add(name);
  }

  /** The entities `forFeature()` registered for this data source in this app. */
  entities(): EntityTarget<ObjectLiteral>[] {
    return entitiesIn(this.ref, this.name);
  }

  /** Records an initialized data source, destroyed if the boot fails. */
  track(dataSource: DataSource): void {
    if (!this.ref) return;

    let set = initialized.get(this.ref.container);

    if (!set) initialized.set(this.ref.container, (set = new Set()));

    set.add(dataSource);
  }

  /** Destroys the data sources this app initialized so far: its boot is failing. */
  async failBoot(): Promise<void> {
    const set = this.ref ? initialized.get(this.ref.container) : undefined;

    if (!set) return;

    const all = [...set];

    set.clear();
    await Promise.allSettled(all.filter((ds) => ds.isInitialized).map((ds) => ds.destroy()));
  }
}
