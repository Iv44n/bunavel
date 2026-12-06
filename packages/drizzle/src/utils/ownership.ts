import type { DrizzleDatabase } from '../drizzle.types';

/** Whether the module closes a database's client on shutdown, and how long it waits. */
export interface Ownership {
  owned: boolean;
  closeTimeout: number;
}

// Keyed by the database, so a database that replaces the provider (a test override) is
// borrowed unless it was registered here too (`drizzleInMemory()` does).
const ownership = new WeakMap<object, Ownership>();

export function markOwnership(db: DrizzleDatabase, value: Ownership): void {
  ownership.set(db, value);
}

export function ownershipOf(db: DrizzleDatabase): Ownership {
  return ownership.get(db) ?? { owned: false, closeTimeout: 5 };
}
