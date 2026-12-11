import { add } from './helpers';

/** Leave this route out of the document. */
export function ApiExcludeEndpoint() {
  const decorate = add({ kind: 'exclude', value: true });

  return (target: unknown, ctx: ClassMethodDecoratorContext) => decorate(target, ctx);
}
