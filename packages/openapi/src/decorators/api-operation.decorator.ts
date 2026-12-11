import type { ApiOperationOptions } from '../interfaces/api-operation-options.interface';
import { add } from './helpers';

/** Summary, description, operationId and deprecation for one route. */
export function ApiOperation(options: ApiOperationOptions) {
  const decorate = add({ kind: 'operation', value: options });

  return (target: unknown, ctx: ClassMethodDecoratorContext) => decorate(target, ctx);
}
