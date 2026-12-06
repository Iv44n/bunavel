import type { ApiBodyOptions } from '../interfaces/api-body-options.interface';
import { add } from './helpers';

/** Describe the request body: a description, content types, or a schema the route doesn't validate. */
export const ApiBody = (options: ApiBodyOptions) => add({ kind: 'body', value: options });
