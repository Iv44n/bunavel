import { add } from './helpers';

/** Group a controller's (or one route's) operations. Default: the controller name, minus 'Controller'. */
export const ApiTags = (...tags: string[]) => add({ kind: 'tags', value: tags });
