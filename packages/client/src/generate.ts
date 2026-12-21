// `bunavel/client/generate`: writes the typed client's route map. Server-side only (it reads the
// file system); the client itself is `bunavel/client`.
export { routeTypes, writeRouteTypes } from './generate/generate-route-types';
export type { RouteSource, RouteTypesOptions, RouteTypesResult } from './interfaces';
