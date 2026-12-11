import { CLASS_LAYER } from '../resilience.constants';

/** @internal Some class in the chain has a class-level resilience decorator. */
export function hasClassLayer(cls: Function): boolean {
  let meta = (cls as { [Symbol.metadata]?: DecoratorMetadataObject | null })[Symbol.metadata];

  for (; meta; meta = Object.getPrototypeOf(meta) as DecoratorMetadataObject | null) {
    if (Object.hasOwn(meta, CLASS_LAYER)) return true;
  }

  return false;
}
