import { ownList, readMeta } from '@bunavel/core/internal';
import type { Class } from '@bunavel/core';
import { ENHANCERS } from '../http.constants';

type EnhancerKind = 'guard' | 'interceptor' | 'filter' | 'metadata';
export type EnhancerDef = {
  /** undefined = applies to the whole class */
  key: string | symbol | undefined;
  kind: EnhancerKind;
  items: unknown[];
};

type ClassOrMethodContext = ClassDecoratorContext | ClassMethodDecoratorContext;

/** What @UseGuards(), @UseInterceptors() and @UseFilters() return: for a class or a method. */
export type EnhancerDecorator = (target: unknown, ctx: ClassOrMethodContext) => void;

export function enhancer(kind: EnhancerKind, items: unknown[]): EnhancerDecorator {
  return (_target: unknown, ctx: ClassOrMethodContext) => {
    ownList<EnhancerDef>(ctx.metadata, ENHANCERS).push({
      key: ctx.kind === 'class' ? undefined : ctx.name,
      kind,
      items,
    });
  };
}

export function getEnhancers(target: Class): EnhancerDef[] {
  // Copied into objects of our own: metadata is read back without a shape the compiler trusts.
  const defs: EnhancerDef[] = [];

  for (const d of readMeta<EnhancerDef[]>(target, ENHANCERS) ?? [])
    defs.push({ key: d.key, kind: d.kind, items: d.items });

  return defs;
}
