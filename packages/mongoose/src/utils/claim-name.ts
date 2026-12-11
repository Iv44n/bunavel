import type { ModuleRef } from '@bunavel/core';
import { currentModuleRef } from '@bunavel/core/internal';
import type { Connection } from 'mongoose';

// Per app (its container): the connection names registered so far, and the connections
// opened, to destroy if the boot fails after them.
const claimed = new WeakMap<object, Set<string>>();
const opened = new WeakMap<object, Set<Connection>>();

/**
 * One connection's registration in an app, built in its module's context before the
 * connection (which injects it): claims the name, so two registrations with one name fail
 * boot before either connects, and tracks the connection for a failing boot.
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
        `MongooseModule: the connection name "${name}" is registered twice; give each connection its own connectionName`,
      );
    }

    names.add(name);
  }

  /** Records a connection, destroyed if the boot fails. */
  track(connection: Connection): void {
    if (!this.ref) return;

    let set = opened.get(this.ref.container);

    if (!set) opened.set(this.ref.container, (set = new Set()));

    set.add(connection);
  }

  /** Destroys the connections this app opened so far: its boot is failing. */
  async failBoot(): Promise<void> {
    const set = this.ref ? opened.get(this.ref.container) : undefined;

    if (!set) return;

    const all = [...set];

    set.clear();
    await Promise.allSettled(all.map((c) => c.destroy()));
  }
}
