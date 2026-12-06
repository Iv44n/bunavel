import { ownList } from '@bunavel/core/internal';
import type { OpenApiEntry, OpenApiMeta } from '../interfaces/openapi-meta.interface';
import { OPENAPI } from '../openapi.constants';

type ClassOrMethodContext = ClassDecoratorContext | ClassMethodDecoratorContext;

export function add(meta: OpenApiMeta) {
  return (_target: unknown, ctx: ClassOrMethodContext) => {
    ownList<OpenApiEntry>(ctx.metadata, OPENAPI).push({
      ...meta,
      key: ctx.kind === 'class' ? undefined : ctx.name,
    });
  };
}
