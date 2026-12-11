import { add } from './helpers';

/** Leave every route of this controller out of the document. */
export function ApiExcludeController() {
  const decorate = add({ kind: 'exclude', value: true });

  return (target: unknown, ctx: ClassDecoratorContext) => decorate(target, ctx);
}
