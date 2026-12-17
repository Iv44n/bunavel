import { requirePeer } from '@bunavel/core/internal';
import type * as TypeOrm from 'typeorm';

/**
 * typeorm, loaded as this package loads, so an app without it fails at startup naming the fix.
 * `DataSource` here is the class the app imports from 'typeorm' (and injects by).
 */
export const typeorm: typeof TypeOrm = requirePeer(
  { feature: 'bunavel/typeorm', specifier: 'typeorm' },
  () => require('./typeorm') as typeof import('./typeorm'),
);

export const { DataSource, EntityManager } = typeorm;
export type DataSource = TypeOrm.DataSource;
export type EntityManager = TypeOrm.EntityManager;
