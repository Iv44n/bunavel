import type { RouteDefinition } from '@bunavel/http';
import { IS_PUBLIC } from '../openapi.constants';

export const isPublic = (route: RouteDefinition) => route.metadata.get(IS_PUBLIC) === true;
