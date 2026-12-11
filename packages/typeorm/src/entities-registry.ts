import { InjectionToken, type ModuleRef, type Provider } from '@bunavel/core';
import type { EntityTarget, ObjectLiteral } from 'typeorm';
import { DEFAULT_DATA_SOURCE } from './typeorm.constants';

type Entity = EntityTarget<ObjectLiteral>;

/**
 * @internal The token of one `forFeature()` call's entities. Nothing injects it: a data source
 * with `autoLoadEntities` finds these by walking the modules of the app it boots in, so each
 * app gets the entities of its own `forFeature()` imports only.
 */
class FeatureEntities extends InjectionToken<null> {
  constructor(
    readonly dataSource: string,
    readonly entities: Entity[],
  ) {
    super(`TypeOrmFeature(${dataSource})`);
  }
}

/** The provider that carries a `forFeature()` call's entities. */
export function featureEntities(entities: Entity[], dataSource?: string): Provider {
  return {
    provide: new FeatureEntities(dataSource ?? DEFAULT_DATA_SOURCE, entities),
    useValue: null,
  };
}

/** The entities `forFeature()` registered for a data source in the app `ref` belongs to. */
export function entitiesIn(ref: ModuleRef | null, dataSource: string): Entity[] {
  const found = new Set<Entity>();

  for (const module of ref?.container.modules ?? [])
    for (const token of module.records.keys())
      if (token instanceof FeatureEntities && token.dataSource === dataSource)
        for (const entity of token.entities) found.add(entity);

  return [...found];
}
